import {join} from 'node:path'
import {lstatSync} from 'node:fs'
import {assert,digest,id,safePath,textFile,workspaceDigest,writeJson} from '../src/files.mjs'
import {activityReplay} from '../src/activity-replay.mjs'
import {budgetView,pendingRequiredFindings} from '../src/task-recovery.mjs'
import {proposalDigest} from '../src/proposals.mjs'
import {dailyBudget} from '../src/daily-stage-budget.mjs'

const lifetime=15*60*1000
const limit=64
const pinned=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const identifier=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
const commands={plan:'task.approve-plan',proposals:'proposal.decide',findings:'findings.select',scope:'task.scope-amend',
  questions:'task.answer'}
const receiptEvents=new Set(['plan_approved','proposal_decided','findings_triaged','findings_decided',
  'review_corrections_authorized','documentation_scope_amended','questions_answered'])
const queueProgress=new Set(['stage_started','budget_paused','blocked','activity_model_changed',
  'private_renames_verified','documentation_deferred_to_review','continuation_review_selected','focused_tests_assessed'])
const statuses={plan:'awaiting_plan_approval',proposals:'awaiting_changes_approval',findings:'awaiting_findings_decision',
  scope:'revision_required',questions:'awaiting_answers'}
const findingDispositions=['accept','false_positive','out_of_scope','remediate']
const terminal=['cancelled','expired','interrupted']
const submissionStates=['attempt','sent','recorded']
const changed='Mobile decision changed. Inspect the current activity locally.'
const unknown='Mobile outcome unknown. Inspect the official receipts locally.'
const check=condition=>assert(condition,changed)
const exact=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key))
const idsValid=ids=>Array.isArray(ids) && ids.length<=100 && ids.every(identifier) && new Set(ids).size===ids.length
const sameIds=(a,b)=>idsValid(a) && idsValid(b) && digest([...a].sort())===digest([...b].sort())
const planBody=plan=>{
  const {approval,digest:recorded,...body}=plan || {}
  check(pinned(recorded) && digest(body)===recorded)
  return {approval,recorded,body}
}

// The application owns this ledger. All read/check/replace sequences run
// synchronously under the service's existing single-writer data-directory lock.
// References identify requests. They never authorize a command.
export function mobileRecoveryService({store,workflows,recovery,mobilePreview,administrativeProjects,managedDecision,busy,unavailable}){
  const epoch=digest(id())
  function access({client,projectId,revision}){
    check(identifier(projectId) && pinned(revision))
    const preview=mobilePreview({client})
    check(preview.revision===revision && preview.trusted.includes(projectId))
    const {file,grant,shared,projects}=administrativeProjects(client)
    const trust=JSON.parse(textFile(file('mobile.json')))
    check(trust.client===client && trust.projects.includes(projectId))
    const files=['grant.json','projects.json','mobile.json'].map(name=>{
      const stat=lstatSync(file(name),{bigint:true})
      check(stat.isFile() && stat.nlink===1n)
      return [String(stat.ino),String(stat.ctimeNs)]
    })
    const owner=digest([client,projectId])
    const binding=digest([owner,grant,shared,projects,trust,files])
    return {client,projectId,owner,binding,revision}
  }
  function ledger(projectId){
    const path=safePath(store.root,join('mobile-recovery',digest(projectId)+'.json'))
    const stat=lstatSync(path,{throwIfNoEntry:false})
    if(stat)check(stat.isFile() && stat.nlink===1 && stat.size<=2097152)
    const raw=textFile(path)
    const saved=raw===null?null:JSON.parse(raw)
    const rows=saved===null?[]:saved.rows
    check(raw===null || exact(saved,['version','project','rows','checksum']) && saved.version===1 &&
      saved.project===digest(projectId) && saved.checksum===digest([saved.version,saved.project,rows]))
    check(Array.isArray(rows) && rows.length<=limit && new Set(rows.map(row=>row.id)).size===rows.length)
    for(const row of rows){
      check(exact(row,['id','owner','binding','identity','reference','epoch','kind','target','ids','decision','managed',
        'operator','budget','baseline','instructions','scope','until','state','choice','start','end','proof','prior','count','all']) &&
        identifier(row.id) && Object.hasOwn(statuses,row.kind) && idsValid(row.ids) &&
        [row.owner,row.binding,row.identity,row.reference,row.epoch,row.target,row.operator,row.budget,row.baseline,
          row.instructions,row.scope].every(pinned) && typeof row.managed==='boolean' && typeof row.all==='boolean' &&
        Number.isSafeInteger(row.until) && row.until>0 && ['pending',...terminal,...submissionStates].includes(row.state) &&
        (row.decision===null || findingDispositions.includes(row.decision)) &&
        (row.prior===null || pinned(row.prior)) && Number.isSafeInteger(row.count) && row.count>=0 &&
        [row.start,row.end].every(value=>Number.isSafeInteger(value) && value>=0) &&
        (row.proof===null || pinned(row.proof)))
      if(submissionStates.includes(row.state))validateChoice(row,row.choice)
      else check(row.choice===null)
      if(row.state==='recorded')check(row.end>row.start && pinned(row.proof))
    }
    function save(){
      const project=digest(projectId)
      writeJson(path,{version:1,project,rows,checksum:digest([1,project,rows])})
    }
    return {rows,save}
  }
  function activity(context,key){
    check(identifier(key))
    const task=store.get('tasks',key)
    check(task.id===key && task.projectId===context.projectId)
    return task
  }
  const identity=task=>digest([task.id,task.projectId,task.workspaceId,task.cwd,task.snapshotId,task.createdAt,
    task.subscriptionGrantDigest,task.draftConnection])
  function proposals(task){
    return task.proposalIds.map(key=>{
      const item=store.get('proposals',key)
      check(item.id===key && item.taskId===task.id && item.projectId===task.projectId && item.target==='workspace' &&
        item.root===task.cwd && item.digest===proposalDigest(item))
      return item
    })
  }
  function snapshot(context,task,row){
    check(task.status===statuses[row.kind] && !task.fullAuto && !task.currentResearch && !busy(task) && !unavailable(task) &&
      !['closed','archived'].includes(task.organization?.state) && task.baseline===workspaceDigest(task.cwd))
    workflows.assertRuntime(task)
    const instruction=workflows.instructionStatus(task)
    check(!instruction.changed && pinned(instruction.digest))
    const operator=digest(task)
    if(row.managed){
      check(managedDecision(commands[row.kind],{manageHere:true,assistantClient:context.client,projectId:context.projectId,
        operatorTaskId:task.id,operatorDigest:operator},context,task))
    }else{
      check(!task.subscriptionGrantDigest || task.subscriptionGrantDigest===context.owner)
      check(!task.draftConnection || task.draftConnection===context.owner)
    }
    const events=store.events(task.id)
    const budget=budgetView(task,events,store).digest
    const daily=dailyBudget(store)
    let target,prior=null,count=0,all=false,inventory=[]
    if(row.kind==='plan'){
      const {approval,recorded,body}=planBody(task.plan)
      check(!approval && body.baseline===task.baseline && body.instructionDigest===instruction.digest && !row.ids.length)
      target=recorded
    }else if(row.kind==='proposals'){
      const {approval,recorded}=planBody(task.plan)
      check(approval?.digest===recorded && row.ids.length)
      prior=recorded
      const pending=proposals(task).filter(item=>['pending','deferred'].includes(item.status))
      const selected=row.ids.map(key=>pending.find(item=>item.id===key))
      check(selected.every(Boolean))
      target=digest(selected.map(item=>[item.id,item.digest]))
      inventory=pending.map(item=>[item.id,item.digest,item.status,item.decision?.at])
      all=selected.length===pending.length
    }else if(row.kind==='findings'){
      check(row.ids.length && findingDispositions.includes(row.decision) &&
        task.automaticHoldContext?.kind!=='recurring_findings')
      const pending=pendingRequiredFindings(task)
      const selected=pending.filter(item=>row.ids.includes(item.id))
      check(sameIds(selected.map(item=>item.id),row.ids) && !pending.some(item=>!row.ids.includes(item.id) &&
        selected.some(other=>other.rootCauseKey===item.rootCauseKey)))
      target=digest(selected)
      count=task.findingDecisions?.length || 0
      prior=task.plan?.digest ?? null
    }else if(row.kind==='scope'){
      check(!row.ids.length && task.stage==='documentation-check')
      const preview=recovery.amendmentPreview(task.id)
      check(preview.operatorDigest===operator && preview.baseline===task.baseline)
      target=preview.digest
      prior=preview.priorDigest
      count=task.planRevisions?.length || 0
    }else{
      check(!row.ids.length && !row.managed && task.questions?.length && task.stage!=='intake')
      check(Array.isArray(task.answers))
      target=digest(task.questions)
      count=task.answers.length
    }
    check(pinned(target) && (prior===null || pinned(prior)))
    const scope=digest([operator,budget,instruction.digest,task.baseline,inventory,workflows.scheduledModel(task.id)?.settings,
      daily.limit===null?null:daily,context.binding,row.kind,row.ids,row.decision,row.managed,target])
    return {operator,budget,baseline:task.baseline,instructions:instruction.digest,scope,target,prior,count,all}
  }
  function current(context,task,row){
    check(row.owner===context.owner && row.binding===context.binding && row.identity===identity(task))
    const observed=snapshot(context,task,row)
    check(Object.entries(observed).every(([key,value])=>row[key]===value))
  }
  function validateChoice(row,choice){
    check(exact(choice,['name','ids','decision','digest']) && Object.hasOwn(commands,row.kind) &&
      choice.name===commands[row.kind] && idsValid(choice.ids))
    if(row.kind==='proposals'){
      check(choice.ids.length && choice.ids.every(key=>row.ids.includes(key)) &&
        ['approve','reject','defer'].includes(choice.decision) && pinned(choice.digest))
    }else if(row.kind==='findings'){
      check(sameIds(choice.ids,row.ids) && choice.decision===row.decision && choice.digest===null)
    }else if(row.kind==='questions'){
      check(!choice.ids.length && choice.decision===null && choice.digest===null)
    }else check(!choice.ids.length && choice.decision===null && choice.digest===row.target)
  }
  // Bind the official answer at its original index without copying its text into the ledger.
  function receiptProof(row,hash,task){
    return row.kind==='questions'?digest([hash,row.reference,task.answers[row.count]]):hash
  }
  function verified(task,row){
    if(row.state!=='recorded' || !activityReplay(store,task).consistent)return false
    const events=store.events(row.id)
    const span=events.slice(row.start,row.end)
    const hash=span.at(-1)?.chain?.hash
    if(span.length!==row.end-row.start || !pinned(hash) || receiptProof(row,hash,task)!==row.proof ||
      span.some(event=>event.taskId!==row.id || !event.frame && receiptEvents.has(event.type)))return false
    const frames=span.filter(event=>event.frame)
    const {choice}=row
    if(row.kind==='proposals'){
      const selected=choice.ids.map(key=>store.get('proposals',key))
      if(frames.length!==selected.length || selected[0]?.digest!==choice.digest)return false
      const expected={approve:'applied',reject:'rejected',defer:'deferred'}[choice.decision]
      return selected.every((item,index)=>{
        const event=frames[index]
        return item.id===choice.ids[index] && item.taskId===row.id && item.projectId===task.projectId &&
          item.target==='workspace' && item.root===task.cwd && item.digest===proposalDigest(item) &&
          item.status===expected && item.decision?.actor==='local_operator' && item.decision.digest===item.digest &&
          item.decision.decision===choice.decision && event.type==='proposal_decided' &&
          event.data?.proposalId===item.id && digest(event.data.decision)===digest(item.decision) &&
          event.frame.approvedPlan===row.prior && (expected!=='applied' ||
            digest(item.appliedPaths)===digest(item.changes.map(change=>change.path)))
      })
    }
    const event=frames[0]
    // pump() can save progress synchronously after the decision. No second
    // decision or unrelated transition belongs to this invocation.
    if(!event || frames.slice(1).some(next=>event.frame.status!=='queued' || !queueProgress.has(next.type) ||
      next.frame.baseline!==event.frame.baseline || next.frame.approvedPlan!==event.frame.approvedPlan))return false
    if(row.kind==='questions'){
      const receipt=task.answers?.[row.count]
      return event.type==='questions_answered' && event.frame.status==='queued' && event.frame.baseline===row.baseline &&
        task.subscriptionGrantDigest===row.owner && Boolean(receipt?.at) && Array.isArray(receipt.questions) &&
        digest(receipt.questions)===row.target && typeof receipt.text==='string' && Boolean(receipt.text.trim())
    }
    if(row.kind==='plan'){
      const plans=[task.plan,...(task.planRevisions || []).map(item=>item.plan)].filter(plan=>plan?.digest===row.target && plan.approval)
      if(plans.length!==1)return false
      const {approval,body}=planBody(plans[0])
      return event.type==='plan_approved' && event.frame.approvedPlan===row.target &&
        approval.actor==='local_operator' && approval.digest===row.target && digest(approval)===digest(event.data) &&
        body.baseline===row.baseline && body.instructionDigest===row.instructions
    }
    if(row.kind==='findings'){
      const receipt=task.findingDecisions?.[row.count]
      if(!receipt || receipt.baseline!==row.baseline || receipt.decision!==choice.decision ||
        !sameIds(receipt.ids,choice.ids) || !receipt.at || event.frame.baseline!==row.baseline)return false
      if(choice.decision!=='remediate')return event.type==='findings_triaged'
      return event.type==='findings_decided' && event.data.decision===choice.decision && event.data.note===receipt.note ||
        event.type==='review_corrections_authorized' && sameIds(event.data.ids,choice.ids) && event.data.note===receipt.note
    }
    const revision=task.planRevisions?.[row.count]
    const next=task.planRevisions?.[row.count+1]?.plan || task.plan
    const {approval,recorded}=planBody(next)
    return event.type==='documentation_scope_amended' && revision?.plan?.digest===row.prior &&
      planBody(revision.plan).approval?.digest===row.prior && revision.actor==='mcp_operator' &&
      revision.amendmentDigest===row.target && revision.baseline===row.baseline &&
      approval?.actor==='mcp_operator' && approval.digest===recorded && approval.priorDigest===row.prior &&
      approval.amendmentDigest===row.target && approval.baseline===row.baseline &&
      event.data.digest===row.target && event.data.priorDigest===row.prior && event.data.planDigest===recorded &&
      event.data.actor==='mcp_operator' && event.frame.approvedPlan===recorded
  }
  function project(context,row){
    const match=row.owner===context.owner && row.binding===context.binding
    if(!match)return null
    let state='stale',unchanged=false
    try {
      const task=activity(context,row.id)
      check(identity(task)===row.identity)
      if(submissionStates.includes(row.state)){
        state='unknown'
        if(verified(task,row)){
          state='confirmed'
          unchanged=digest(task)===row.operator
        }
      }else{
        current(context,task,row)
        state=row.state==='pending' && Date.now()>=row.until?'expired':
          row.state==='pending' && row.epoch!==epoch?'interrupted':row.state
      }
    }catch {if(submissionStates.includes(row.state))state='unknown'}
    const confirmed=state==='confirmed'
    return {id:row.id,kind:row.kind,state,managed:row.managed,
      ...(['plan','scope'].includes(row.kind) && state!=='stale' && {digest:row.target}),
      ...(state==='pending' && {until:row.until}),
      ...(confirmed && {decision:row.kind==='questions'?'answered':row.choice.decision ?? 'approve',selection:digest([...row.choice.ids].sort()),
        all:row.all && row.choice.ids.length===row.ids.length,current:unchanged}),
      next:confirmed?'inspect_existing_outcome':['stale','unknown'].includes(state)?'inspect_locally':
        state==='pending'?'wait_for_form_or_expiry':'request_fresh_form'}
  }
  function request(input){
    const common=['client','projectId','revision','operation']
    const fields={list:[],inspect:['id'],open:['id','previous','kind','target','ids','decision','managed','operatorDigest','budgetDigest'],
      close:['id','reference','state'],check:['id','reference'],attempt:['id','reference','choice']}
    check(input && Object.hasOwn(fields,input.operation) && exact(input,[...common,...fields[input.operation]]))
    const context=access(input)
    const {rows,save}=ledger(input.projectId)
    if(input.operation==='list')return {recovery:rows.map(row=>project(context,row)).filter(Boolean)}
    const task=activity(context,input.id)
    const row=rows.find(item=>item.id===input.id)
    const version=row?digest(row):null
    if(input.operation==='inspect'){
      if(row && (row.owner!==context.owner || row.binding!==context.binding))throw new Error(changed)
      return {version,reference:row?.reference ?? null,recovery:row?project(context,row):null}
    }
    if(input.operation==='open'){
      check(input.previous===version && Object.hasOwn(statuses,input.kind) && pinned(input.target) &&
        idsValid(input.ids) && typeof input.managed==='boolean' && pinned(input.operatorDigest) && pinned(input.budgetDigest) &&
        (input.kind==='findings'?findingDispositions.includes(input.decision):input.decision===null))
      if(row){
        const previous=project(context,row)
        check(previous && [...terminal,'confirmed'].includes(previous.state))
        if(previous.state!=='confirmed')check(row.kind===input.kind && row.target===input.target &&
          digest(row.ids)===digest(input.ids) && row.decision===input.decision && row.managed===input.managed)
      }
      const fresh={id:task.id,owner:context.owner,binding:context.binding,identity:identity(task),reference:digest(id()),epoch,
        kind:input.kind,ids:input.ids,decision:input.decision,managed:input.managed}
      const observed=snapshot(context,task,fresh)
      check(observed.target===input.target && observed.operator===input.operatorDigest && observed.budget===input.budgetDigest)
      Object.assign(fresh,observed,{until:Date.now()+lifetime,state:'pending',choice:null,start:0,end:0,proof:null})
      if(row)rows.splice(rows.indexOf(row),1)
      if(rows.length>=limit){
        // Never evict an unresolved submission or a live challenge.
        const index=rows.findIndex(item=>item.state==='recorded' && project(context,item)?.state==='confirmed' &&
          ['closed','archived'].includes(activity(context,item.id).organization?.state))
        assert(index>=0,'Mobile recovery storage is full. Inspect outstanding decisions locally.')
        rows.splice(index,1)
      }
      rows.push(fresh)
      save()
      return {reference:fresh.reference,until:fresh.until}
    }
    check(row && row.owner===context.owner && row.binding===context.binding && row.epoch===epoch &&
      row.state==='pending' && pinned(input.reference) && row.reference===input.reference)
    if(input.operation==='close'){
      check(terminal.includes(input.state))
      row.state=Date.now()>=row.until?'expired':input.state
      save()
      return {state:row.state}
    }
    current(context,task,row)
    check(Date.now()<row.until)
    if(input.operation==='check'){
      check(row.kind==='questions')
      return {current:true}
    }
    validateChoice(row,input.choice)
    row.choice=input.choice
    row.state='attempt'
    save()
    return {state:'attempt'}
  }
  // Called only after the existing application gates. A single synchronous
  // business invocation owns the exact journal interval sealed on return.
  function enter(name,input,mobile){
    check(!mobile.session && pinned(mobile.recovery) && input.operatorTaskId && input.projectId===mobile.projectId)
    const context=access(mobile)
    const {rows,save}=ledger(context.projectId)
    const task=activity(context,input.operatorTaskId)
    const row=rows.find(item=>item.id===task.id)
    assert(row && row.state==='attempt' && row.reference===mobile.recovery && row.epoch===epoch,unknown)
    current(context,task,row)
    const choice=row.choice
    check(name===choice.name && input.operatorDigest===row.operator && row.managed===(input.manageHere===true) &&
      !input.delegated && Date.now()<row.until)
    if(row.kind==='proposals'){
      const batch=input.batch || [input]
      check(digest(batch.map(item=>item.id))===digest(choice.ids) && input.id===choice.ids[0] &&
        input.digest===choice.digest && input.decision===choice.decision &&
        batch.every(item=>store.get('proposals',item.id).digest===item.digest))
    }else if(row.kind==='findings')check(input.taskId===task.id && sameIds(input.ids,choice.ids) && input.decision===choice.decision)
    else if(row.kind==='questions')check(input.id===task.id && input.assistantClient===context.client &&
      !row.managed && pinned(input.recoveryDigest))
    else check((row.kind==='plan'?input.id:input.taskId)===task.id && input.digest===row.target)
    row.start=store.events(task.id).length
    row.state='sent'
    save()
    return result=>{
      const events=store.events(task.id)
      const end=events.length
      const proof=events.at(-1)?.chain?.hash
      assert(end>row.start && pinned(proof),unknown)
      if(row.kind==='questions'){
        // The official answer command can bind an unbound activity to this connection.
        const bound=identity({...task,subscriptionGrantDigest:context.owner})
        assert(identity(result)===bound && result.subscriptionStartDigest===input.recoveryDigest &&
          result.answers?.length===row.count+1 && result.answers[row.count]?.text===input.text,unknown)
        row.identity=bound
      }
      row.end=end
      row.proof=receiptProof(row,proof,result)
      row.state='recorded'
      save()
      return result
    }
  }
  return {request,enter}
}
