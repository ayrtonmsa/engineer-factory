export const scopedProfile=task=>Boolean(task.draftConnection && !task.customActivity &&
  !task.feedbackProtocol && !task.merge && ['workspace','read'].includes(task.target))

// A forecast is advisory. It never authorizes a transition.
export function approvalForecast(task){
  const {status='draft',target,fullAuto,delegateProposals,plan,stage}=task
  const gates=[]
  const add=(reason,when='conditional')=>gates.push({reason,when})
  if(status==='draft' && !fullAuto)add('provider_consent','before_start')
  if(status==='ready_for_manual_review')add('human_review','pending')
  else if(status.startsWith('awaiting_') || status==='revision_required')
    add(status==='revision_required' && stage==='documentation-check'?'documentation_scope':status,'pending')
  if(target==='workspace' && !['completed','ready_for_manual_review'].includes(status)){
    if(!plan?.approval && status!=='awaiting_plan_approval')add(fullAuto?'outside_policy':'plan_digest')
    if(!delegateProposals && !fullAuto && task.requestedConduct!=='automatic')add('proposal_changes')
    if(stage!=='documentation-check' || status!=='revision_required')add('documentation_scope')
    add('human_review','handoff')
  }
  if(target==='instructions')add('instruction_changes')
  add('external_client_or_os','external')
  return gates
}
