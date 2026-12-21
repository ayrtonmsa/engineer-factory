export function opinionFields({id,projectId,client,baseline,operatorDigest,handoffDigest,reason,verdict}){
  return {id,projectId,client,baseline,operatorDigest,handoffDigest,reason,verdict}
}

export const scopedProfile=task=>Boolean(task.draftConnection && !task.customActivity &&
  !task.feedbackProtocol && !task.merge && ['workspace','read'].includes(task.target))

// A forecast is advisory. It never authorizes a transition.
export function approvalForecast(task,store){
  const {status='draft',target,fullAuto,delegateProposals,plan,stage}=task
  const gates=[]
  const add=(reason,when='conditional')=>gates.push({reason,when})
  if(['completed','incomplete'].includes(status) || ['closed','archived'].includes(task.organization?.state))return gates
  if(!fullAuto && ['failed','interrupted','blocked','awaiting_answers','revision_required'].includes(status))
    add('provider_consent','before_resume')
  if(status==='draft' && !fullAuto)add('provider_consent','before_start')
  if(status==='ready_for_manual_review')add('human_review','pending')
  else if(status.startsWith('awaiting_') || status==='revision_required')
    add(status==='revision_required' && stage==='documentation-check'?'documentation_scope':status,'pending')
  if(target==='workspace' && !['completed','ready_for_manual_review'].includes(status)){
    if(!plan?.approval && status!=='awaiting_plan_approval')add(fullAuto?'outside_policy':'plan_digest')
    const approved=plan?.approval || task.planRevisions?.some(r=>r.plan?.approval)
    const automatic=approved?task.autoConduct && delegateProposals:task.requestedConduct==='automatic'
    const receipt=task.feedbackReceipts
    let pending
    if(task.feedbackProtocol && status==='awaiting_changes_approval' && store){
      try{pending=task.proposalIds?.map(id=>store.get('proposals',id)).filter(p=>p.status==='pending')}
      catch{pending=null} // An incomplete forecast must leave the decision visible.
    }
    const pendingBound=status!=='awaiting_changes_approval' || (receipt && receipt.plan===plan?.digest &&
      receipt.baseline===task.baseline && pending?.length && receipt.proposals?.length===pending.length &&
      pending.every((p,i)=>p.id===receipt.proposals[i].id && p.digest===receipt.proposals[i].digest))
    const protectedFeedback=task.feedbackProtocol || plan?.feedback
    const delegated=protectedFeedback
      ? pendingBound && automatic && plan?.feedback?.allowDelegation && plan.feedback.assessments?.every(a=>a.impact==='preserve') &&
        (!plan.approval || plan.approval.conduct==='automatic') && !task.automaticHold && !task.questions?.length
      : approved || !task.requestedConduct?delegateProposals:task.requestedConduct==='automatic'
    if(!delegated && !fullAuto)add('proposal_changes')
    if(stage!=='documentation-check' || status!=='revision_required')add('documentation_scope')
    add('human_review','handoff')
  }
  if(target==='instructions' && status!=='completed')add('instruction_changes')
  add('external_client_or_os','external')
  return gates
}

export function currentReviewFindings(task){
  const records=Array.isArray(task.results)?task.results:[]
  return ['quality','review'].flatMap(stage=>{
    const last=records.findLast(row=>row?.stage===stage && row.baseline===task.baseline)
    return Array.isArray(last?.result?.findings)?last.result.findings.filter(item=>item?.id && item.title):[]
  })
}

export function initialReviewFix(task){
  return task.profile==='review-fix' && task.stage==='review' && task.stageIndex===0 && !task.plan
}
