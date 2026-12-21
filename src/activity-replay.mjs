import {proposalDigest} from './proposals.mjs'
import {existsSync} from 'node:fs'
import {assert,digest,workspaceDigest} from './files.mjs'

// Keep content, prompts, notes, paths and credentials out of the replay projection.
export function activityFrame(task) {
  return {
    version:1, projectId:task.projectId, profile:task.profile, runtime:task.runtime?.digest,
    flow:digest([task.profile,task.stages,task.project?.providerPolicy,task.project?.stageModels,task.snapshotId]),
    revision:task.reviewProvenance?.headSha || task.baseSha, comparisonBase:task.reviewProvenance?.baseSha,
    status:task.status, stage:task.stage, index:task.stageIndex, attempts:task.attempts,
    baseline:task.baseline, plan:task.plan?.digest, approvedPlan:task.plan?.approval?.digest,
    proposals:task.proposalIds || [], pendingArtifact:task.pendingArtifact || null,
    artifacts:(task.externalArtifacts || []).map(item=>({id:item.id,digest:item.currentDigest || item.sourceDigest})),
  }
}

// Detect missing and reordered journal entries. This is a consistency check,
// not a signature. Legacy records are folded in without rewriting their bytes.
export function journalLink(previous,event,appending=false) {
  const {chain,...record}=event
  const sequence=(previous?.sequence||0)+1
  const hash=digest([sequence,previous?.hash||null,record])
  const valid=chain ? chain.sequence===sequence && chain.hash===hash : appending || (!previous?.linked && !record.anchored)
  return {sequence,hash,linked:appending || Boolean(chain)||Boolean(previous?.linked),intact:valid && previous?.intact!==false}
}

export function replayEvents(id, events) {
  const seen=new Set()
  const attempts=[],decisions=[]
  let last,created=false,integrity
  const approvals=[]
  for(const event of events) {
    assert(event.taskId===id && event.id && !seen.has(event.id),'Invalid activity event sequence.')
    seen.add(event.id)
    integrity=journalLink(integrity,event)
    if(event.type==='plan_approved' || event.type==='budget_increased'){
      const key=event.data?.digest
      approvals.push({type:event.type,digest:key,at:event.at})
    }
    if(event.frame) {
      assert(event.frame.version===1 && (!last || last.frame.projectId===event.frame.projectId),'Incompatible activity frame.')
      if(event.type==='created') created=true
      last=event
    }
    if(event.type==='runtime_selected') {
      const {attemptId,stage,provider,model}=event.data
      attempts.push({attemptId,stage,provider,model})
    }
    if(event.type==='proposal_decided') {
      const {proposalId,decision}=event.data
      decisions.push({proposalId,decision:decision.decision,digest:decision.digest,at:event.at})
    }
  }
  return {id,version:1,created,eventCount:seen.size,lastEventId:last?.id || null,state:last?.frame || null,attempts,decisions,approvals,integrity}
}

// The append and record writes are distinct. Treat gaps as unverified, never as authorization.
export function activityReplay(store,task) {
  const events=store.events(task.id)
  const replay=replayEvents(task.id,events)
  if (!store.matchesJournalHead(task.id,replay.integrity,events.at(-1)?.anchored)) {
    replay.integrity={...replay.integrity,intact:false}
  }
  const issues=[]
  if (replay.integrity?.intact===false) issues.push('journal_integrity_mismatch')
  if (!replay.created) issues.push('missing_creation_frame')
  if (digest(replay.state)!==digest(activityFrame(task))) issues.push('state_mismatch')
  const receipts=store.forTasks('proposals',new Set([task.id]))
  const byId=new Map(receipts.map(row=>[row.id,row]))
  const applied=[]
  for (const row of receipts) {
    if (['applying','recovery_required'].includes(row.status)) issues.push('proposal_recovery_required')
    if (row.status!=='applied') continue
    const record=replay.decisions.find(item=>item.proposalId===row.id && item.decision==='approve' && item.digest===row.digest)
    if (!record || proposalDigest(row)!==row.digest || row.decision?.digest!==row.digest || row.decision.decision!=='approve') issues.push('unverified_application')
    else applied.push(row.id)
  }
  for (const record of replay.decisions) {
    const row=byId.get(record.proposalId)
    if (!row || row.digest!==record.digest || (record.decision==='approve' && row.status!=='applied')) issues.push('receipt_mismatch')
  }
  if (replay.state?.proposals.some(id=>!byId.has(id))) issues.push('missing_proposal')
  const consistent=!issues.length
  return {...replay,applied,consistent,issues:[...new Set(issues)],
    next:!consistent?'inspect_records':task.status==='interrupted'?'preview_resume':
      ['completed','incomplete','ready_for_manual_review'].includes(task.status)?'read_report':'check_progress'}
}


// Recover only a missing task record. An event cannot authorize execution,
// reconstruct a removed checkout or replace a proposal receipt.
export function restoreActivity(store,workflows,projects,input,apply) {
  const {id,projectId}=input
  assert(!existsSync(store.path('tasks',id)) && !workflows.active.has(id),'Activity record exists or is active.')
  const task=store.checkpoint(id)
  assert(task.id===id && task.projectId===projectId && !task.autoConduct && !task.currentResearch &&
    !task.delegateProposals && !task.delegateLintFixes &&
    ['interrupted','completed','ready_for_manual_review'].includes(task.status),'Unsupported checkpoint.')
  const last=store.events(id).at(-1)
  assert(last?.checkpointDigest===digest(task),'Last event does not match this checkpoint.')
  const replay=activityReplay(store,task)
  assert(replay.consistent && replay.lastEventId===last.id,'Activity history requires inspection.')
  const project=store.get('projects',projectId)
  assert(project.repository===task.project.repository && project.instructionsRoot===task.project.instructionsRoot,
    'Project source changed.')
  const cwd=task.workspaceId?projects.assertWorkspace(projectId,task.workspaceId).path:project.repository
  assert(cwd===task.cwd && workspaceDigest(cwd)===task.baseline,'Workspace changed.')
  assert(!workflows.instructionStatus(task).changed,'Instructions changed.')
  const packet={id,projectId,status:task.status,stage:task.stage,attempts:task.attempts,
    checkpointDigest:last.checkpointDigest,history:replay.integrity.hash,applied:replay.applied}
  const result={...packet,digest:digest(packet)}
  if(!apply)return result
  assert(input.confirm===true && input.digest===result.digest,'Confirm the exact recovery.')
  store.restoreCheckpoint(task)
  return {...result,restored:true}
}
