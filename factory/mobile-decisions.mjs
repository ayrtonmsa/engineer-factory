import {secret} from '../src/workspace-context.mjs'
import {digest} from '../src/files.mjs'
import {pendingRequiredFindings} from '../src/task-recovery.mjs'
import {Closed} from './local-dialog.mjs'
import {defaultsPrompt,defaultsTools} from './assistant-defaults.mjs'
import {plannerResearchPrompt} from './planner-research.mjs'
import {remotePrompt,remoteWrites} from './assistant-remote.mjs'

export const formTimeout=15*60*1000
const deliveryTools=['factory_commit_preview','factory_commit','factory_cleanup']
export const remoteDecisions={
  supported:[...defaultsTools,...remoteWrites,'factory_agent_review','factory_create','factory_review_batch','factory_decision','factory_answer','factory_research','factory_resume',
    'factory_change_model','factory_revise_plan','factory_budget','factory_evidence','factory_delegation','factory_verify',
    ...deliveryTools],
  remoteOnly:deliveryTools,
  desktopOnly:['enrollment','os_login','persistent_mobile_trust','project_registration','project_sharing','project_hooks','full_auto_batches'],
}
const startTools=['factory_create','factory_resume','factory_decision']

const pinned=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
function activityPrompt(tool,d){
  if(!d)return false
  if(['factory_create','factory_decision'].includes(tool) && d.details?.status==='workspace_validation' && pinned(d.plan?.digest))return true
  const bound=d.id && pinned(d.operatorDigest)
  if(tool==='factory_agent_review')return bound && pinned(d.baseline) && d.reason && d.verdict
  if(tool==='factory_budget')return bound && d.input?.taskId===d.id && pinned(d.input.digest) && d.input.limits && d.proposed
  if(tool==='factory_evidence')return bound && d.input?.id===d.id && pinned(d.baseline) && d.input.digest===d.baseline && d.input.reference
  if(tool==='factory_answer')return bound && d.status==='awaiting_answers' &&
    (d.stage==='intake' ? d.questionId && d.question && d.text : d.questions?.length && d.text && pinned(d.preview?.startDigest))
  if(tool==='factory_research')return plannerResearchPrompt(d)
  if(tool==='factory_resume')return bound && (pinned(d.preview?.digest) || d.planDigest && pinned(d.preview?.startDigest))
  if(tool==='factory_delegation')return d.request?.id && pinned(d.plan?.digest) && d.request.planDigest===d.plan.digest
  if(tool==='factory_verify')return d.id && pinned(d.digest) && d.network===false && d.checks?.length
  if(tool==='factory_acknowledge')return d.id && d.revision
  if(tool==='factory_commit_preview')return bound && pinned(d.baseline) && ['codex','claude','gemini'].includes(d.route?.provider)
  if(tool==='factory_commit')return bound && typeof d.note==='string' && Boolean(d.note.trim()) &&
    Boolean(d.plan?.id) && pinned(d.plan.digest) && d.plan.status==='pending' && Boolean(d.plan.hooks && typeof d.plan.hooks==='object')
  if(tool==='factory_cleanup')return pinned(d.digest) && Array.isArray(d.candidates) &&
    d.candidates.length>=1 && d.candidates.length<=20 &&
    d.candidates.every(item=>item?.id && item.status==='eligible')
  if(tool==='factory_review_batch')return Array.isArray(d)?d.length && d.every(item=>item.row?.id &&
    item.preview?.selection?.id===item.row.id && item.preview.startDigest===digest(item.preview.selection) && !item.preview.blocked?.length):
    d.projectId && (d.sources?.length || d.batchId && d.prepared?.length && d.limits)
  if(tool==='factory_create')return d.projectId && (d.url || d.profile && d.goal && d.limits || d.headSha && pinned(d.digest))
  if(tool==='factory_decision')return bound && (['queued','running'].includes(d.status) ||
    d.stage==='intake' && d.question && d.note || d.limits && (pinned(d.current?.digest) || pinned(d.budgetDigest)) ||
    d.status==='awaiting_findings_decision' && d.required?.length) ||
    d.stage==='plan' && pinned(d.digest) && (d.stateDigest || d.answers)
  return false
}
export function mobilePrompt(tool,details){
  if(remoteWrites.includes(tool))return remotePrompt(tool,details)
  if(defaultsTools.includes(tool))return defaultsPrompt(tool,details)
  return Boolean(details && (
    activityPrompt(tool,details) ||
    tool==='factory_change_model' && details.modelChange ||
    tool==='factory_create' && details.base?.digest ||
    startTools.includes(tool) && details.startDigest && details.notice ||
    tool==='factory_answer' && details.stage==='plan' && details.status==='awaiting_answers' ||
    tool==='factory_revise_plan' && details.plan?.digest && details.input?.digest===details.plan.digest ||
    tool==='factory_decision' && (details.interactive==='scope' && details.status==='revision_required' &&
      details.stage==='documentation-check' && details.preview?.digest ||
      details.interactive==='contract' && details.status==='awaiting_plan_approval' && details.digest && details.feedback || details.plan && details.status==='awaiting_plan_approval' ||
      (details.proposal || details.interactive==='proposals') && details.status==='awaiting_changes_approval' ||
      details.interactive==='triage' && details.status==='awaiting_findings_decision')))
}

// Only skip identical leading and trailing lines. Keep every changed line and the original receipt.
function displayChange(change){
  const {before,after}=change
  if(typeof before!=='string' || typeof after!=='string' || before.length+after.length<8000)return change
  const a=before.split('\n'),b=after.split('\n')
  let first=0,last=0
  while(first<a.length && first<b.length && a[first]===b[first])first++
  while(last<Math.min(a.length,b.length)-first && a.at(-1-last)===b.at(-1-last))last++
  const start=Math.max(0,first-3),end=Math.max(0,last-3)
  return {path:change.path,firstLine:start+1,unchangedTrailingLines:end,
    before:a.slice(start,a.length-end).join('\n'),after:b.slice(start,b.length-end).join('\n')}
}
function decisionMessage(label,packet,tr,reopened){
  const {projectId,details}=packet
  const selected=details.selection || details.preview?.selection || details
  const limits=selected.limits || details.limits || details.proposed || details.preview?.limits
  const stages=Array.isArray(selected.stages)?selected.stages:[]
  const providers=[...new Set(stages.filter(stage=>stage?.provider).map(stage=>
    stage.provider+(stage.serviceTier==='fast'?' /fast':'')))]
  const branch=selected.branch || details.base?.workspaceBranch
  const summary=[
    label,
    reopened && tr('Nova confirmação após expiração','Fresh confirmation after expiry'),
    tr('Projeto','Project')+' · '+(packet.projectName?JSON.stringify(packet.projectName)+' · ':'')+projectId,
    selected.id && tr('Atividade','Activity')+' · '+selected.id,
    branch && 'Branch · '+JSON.stringify(branch),
    selected.goal && tr('Objetivo','Goal')+' · '+JSON.stringify(selected.goal),
    details.proposal?.changes?.length && tr('Arquivos','Files')+' · '+
      JSON.stringify(details.proposal.changes.map(item=>({path:item.path,delete:item.after===null}))),
    details.questions?.length && [tr('Perguntas','Questions')+':',...details.questions.map((question,index)=>`${index+1}. ${question}`)].join('\n'),
    providers.length && tr('Provedores','Providers')+' · '+providers.join(', '),
    selected.conduct && tr('Condução','Conduct')+' · '+selected.conduct,
    limits?.maxCallsPerProvider && tr('Chamadas por provedor','Calls per provider')+' · '+limits.maxCallsPerProvider,
    limits?.tokens && (limits.tokens==='unlimited'
      ? tr('Sem limite de tokens da atividade','No activity token limit')
      : tr('Limite de tokens','Token limit')+' · '+limits.tokens),
    selected.lintBeforeReview && tr('Lint antes da revisão','Lint before review'),
    selected.testBeforeReview && tr('Testes isolados antes da revisão','Isolated tests before review'),
    tr('Confira os detalhes antes de autorizar. Prazo de 15 minutos.','Review details before authorizing. 15 minute limit.'),
  ].filter(Boolean)
  // Keep every decision field, including the full plan or proposal and its digest.
  return summary.join('\n')+'\n\n'+tr('Detalhes completos','Full details')+'\n'+
    JSON.stringify(details,null,2)+'\n'+tr('Cliente','Client')+' · '+packet.client
}

// Split at Unicode boundaries. Reading another page is never an approval.
function pagesOf(message,tr){
  if(Buffer.byteLength(message)<=32000)return [message]
  const pages=[]
  let page='',size=0
  for(const char of message){
    const bytes=Buffer.byteLength(char)
    if(size+bytes>31000){
      pages.push(page)
      page=''
      size=0
    }
    page+=char
    size+=bytes
  }
  pages.push(page)
  return pages.map((content,index)=>tr('Página','Page')+' '+(index+1)+'/'+pages.length+'\n'+content)
}

// Only a form for the pending decision can label its inbox row. Keep the full
// packet binding for re-opening separate from this read-only status hint.
function decisionKey(tool,details){
  const {id,status,operatorDigest}=details
  if(!id || !pinned(operatorDigest))return
  const key=payload=>digest([tool,id,status,operatorDigest,payload])
  if(tool==='factory_answer' && status==='awaiting_answers' && details.questions?.length)
    return key(details.questions)
  if(tool!=='factory_decision')return
  if(status==='awaiting_plan_approval' && pinned(details.plan?.digest))
    return key(details.plan.digest)
  if(status==='awaiting_changes_approval'){
    const group=details.proposals || (details.proposal && [details.proposal])
    if(group?.length)return key(group.map(({id,digest})=>[id,digest]))
  }
  if(status==='awaiting_findings_decision'){
    const findings=details.findings || details.required
    if(findings?.length)return key(findings.map(item=>item.id))
  }
}

// A trusted interactive client is authorized locally, per connection and project.
// No approval argument is accepted from the model or persisted between sessions.
export function mobileDecisions(server,clock=Date.now) {
  const grants=new Map()
  const revisions=new Map()
  const drafts=new Map()
  const expired=new Map()
  function forget(projectId) {
    const entry=drafts.get(projectId)
    if(entry)clearTimeout(entry.timer)
    drafts.delete(projectId)
  }
  function recover(projectId,binding) {
    const entry=drafts.get(projectId)
    if(!entry || entry.until<=clock() || entry.binding!==binding)throw new Closed()
    return entry.text
  }
  async function answer(projectId,binding,text,display,signal) {
    forget(projectId)
    try {
      return await display()
    } catch(error) {
      // Retain only an unapproved draft, never a decision or an execution permit.
      if((signal?.aborted || error.name==='AbortError' || error.name==='TimeoutError' || error.code===-32001) && !secret.test(text)){
        const ttl=15*60*1000
        const timer=setTimeout(()=>forget(projectId),ttl).unref()
        drafts.set(projectId,{binding,text,until:clock()+ttl,timer})
      }
      throw error
    }
  }
  const supported=()=>Boolean(server.getClientCapabilities?.()?.elicitation?.form)
  function status(projectId){
    const grant=grants.get(projectId)
    const until=grant?.until
    const pending=expired.get(projectId)
    if(pending && pending.until<=clock())expired.delete(projectId)
    const persistent=grant?.persistent===true
    const enabled=supported() && (persistent || until>clock())
    return {supported:supported(),enabled,persistent,...(!persistent && until>clock() && {until}),
      ...(!supported() && {next:'Use an authorized interactive MCP connection with elicitation.form. Protected activities require the originating connection. Reads and already delegated work remain available.'}),
      ...(enabled && expired.has(projectId) && (pending.cancelled ?
        {cancelled:{tool:pending.tool,until:pending.until,next:'inspect_then_request_fresh_form'}}:
        {reopen:{tool:pending.tool,until:pending.until}}))}
  }
  function sync(projectId,preview){
    if(!preview?.revision || !preview.projects?.some(item=>item.id===projectId))throw new Closed()
    if(revisions.get(projectId)!==preview.revision){
      grants.delete(projectId)
      revisions.set(projectId,preview.revision)
      expired.delete(projectId)
      forget(projectId)
    }
    if(preview.trusted.includes(projectId) && !grants.get(projectId)?.persistent)
      grants.set(projectId,{persistent:true,until:Infinity})
    return status(projectId)
  }
  function set(projectId,enabled,session){
    expired.delete(projectId)
    forget(projectId)
    if(!grants.get(projectId)?.persistent){
      if(enabled && supported())grants.set(projectId,{until:session?.until ?? clock()+8*3600000,session:session?.session})
      else grants.delete(projectId)
    }
    return status(projectId)
  }
  function guard(projectId){
    const grant=grants.get(projectId)
    return ()=>Boolean(grant && grants.get(projectId)===grant && status(projectId).enabled)
  }
  function authorization(client,projectId){
    const grant=grants.get(projectId)
    const revision=revisions.get(projectId)
    if(!revision || !status(projectId).enabled || !grant.persistent && !grant.session)throw new Closed()
    return {client,projectId,revision,...(grant.session && {session:grant.session})}
  }
  async function expiredFor(projectId,row,inspect){
    if(expired.get(projectId)?.cancelled)return false
    if(row.execution?.humanDecision!=='pending' || !status(projectId).enabled)return false
    const entry=expired.get(projectId)
    if(!entry?.decision || entry.id!==row.id || !row.revision || entry.revision!==row.revision)return false
    // A missing view cannot prove expiry. Keep the inbox readable without replaying the form.
    const view=await inspect().catch(()=>null)
    if(!view?.task)return false
    const {task,operatorDigest,proposals}=view
    if(task.id!==row.id || task.projectId!==projectId || task.status!==row.status ||
      !status(projectId).enabled || expired.get(projectId)!==entry)return false
    const current={id:task.id,status:task.status,operatorDigest,plan:task.plan,questions:task.questions}
    if(task.status==='awaiting_changes_approval')current.proposals=proposals.filter(p=>
      p.taskId===task.id && p.target==='workspace' && ['pending','deferred'].includes(p.status))
    if(task.status==='awaiting_findings_decision')current.findings=pendingRequiredFindings(task)
    return entry.decision===decisionKey(entry.tool,current)
  }
  async function confirm(label,packet,signal,tr,tool,verify,row,recovery){
    const {projectId,details}=packet
    const defaults=defaultsTools.includes(tool)
    const delivery=remoteDecisions.remoteOnly.includes(tool)
    const remote=remoteWrites.includes(tool)
    if(remote && (!packet.client || !projectId || !remotePrompt(tool,details,projectId,packet.client)))throw new Closed()
    if(defaults && (!projectId || !packet.client || !defaultsPrompt(tool,details,projectId,packet.client)))throw new Closed()
    const answering=tool==='factory_answer' && details.status==='awaiting_answers' && details.stage!=='intake' &&
      Array.isArray(details.questions) && details.questions.length && details.preview?.startDigest && details.text
    const generic=activityPrompt(tool,details)
    if(details.projectId && details.projectId!==projectId)throw new Closed()
    if(tool==='factory_review_batch' && Array.isArray(details) && details.some(item=>item.preview?.selection?.projectId!==projectId))throw new Closed()
    if(tool && !mobilePrompt(tool,details))throw new Closed()
    const change=details.modelChange
    const modelChange=tool==='factory_change_model' && pinned(change?.digest) &&
      change.selection?.id===details.id && change.selection?.projectId===projectId &&
      change.selection.operatorDigest===details.operatorDigest && pinned(details.operatorDigest) &&
      change.digest===digest(change.selection) && change.selection.changes?.length
    if(tool==='factory_change_model' && !modelChange)throw new Closed()
    const workspace=tool==='factory_create' && pinned(details.base?.digest) && details.goal && details.limits
    const start=startTools.includes(tool) && pinned(details.startDigest) &&
      details.selection?.projectId===projectId && details.selection.id && details.notice &&
      details.startDigest===digest(details.selection) &&
      Array.isArray(details.blocked) && !details.blocked.length
    const interactive=tool==='factory_decision' && mobilePrompt(tool,details) && details.interactive
    if(details.interactive==='scope'){
      const {digest:displayed,...body}=details.preview || {}
      if(interactive!=='scope' || !pinned(displayed) || digest(body)!==displayed || !pinned(details.operatorDigest) ||
          body.operatorDigest!==details.operatorDigest || body.taskId!==details.id || !pinned(body.priorDigest) ||
          body.currentPlan?.digest!==body.priorDigest || !body.scope || !body.impact || !body.checks)throw new Closed()
    }
    const guides=interactive==='guides'?details.plan?.guideOffer?.files:null
    if(details.interactive==='guides'){
      const {digest:recorded,...body}=details.plan || {}
      if(interactive!=='guides' || details.conduct!=='automatic' || !pinned(recorded) || digest(body)!==recorded ||
          !Array.isArray(guides) || !guides.length || guides.length>32 ||
          guides.some(file=>!file.path || !pinned(file.sha256)) || new Set(guides.map(file=>file.path)).size!==guides.length)throw new Closed()
    }
    const proposals=interactive==='proposals'?details.proposals:null
    if(interactive==='proposals' && (!Array.isArray(proposals) || !proposals.length || proposals.length>100 ||
      proposals.some(p=>!pinned(p.digest) || !p.id || !Array.isArray(p.changes))))throw new Closed()
    if(details.startDigest && !start)throw new Closed()
    if(details.preview?.startDigest && (details.preview.selection?.projectId!==projectId || details.preview.selection.id!==details.id ||
      details.preview.startDigest!==digest(details.preview.selection) || details.preview.blocked?.length))throw new Closed()
    const selection=defaults || remote || modelChange || answering || workspace || start || interactive || generic ? {digest:digest(packet)} : details.plan || details.proposal
    const text=JSON.stringify(packet,null,2)
    // File proposals include both complete versions. Keep the per-page limit unchanged.
    const proposal=tool==='factory_decision' && details.status==='awaiting_changes_approval' &&
      details.proposal?.digest && !details.plan && Array.isArray(details.proposal.changes)
    const display=proposals?{...packet,details:{...details,proposals:proposals.map(({id,title,digest,reason,changes})=>
      ({id,title,digest,reason,changes:changes.map(displayChange)}))}}:packet
    const maxBytes=proposals?4194304:proposal?256000:96000
    if(!status(projectId).enabled || !selection?.digest || (!defaults && !generic && !workspace && !start && !details.operatorDigest))throw new Closed()
    if(secret.test(text) || Buffer.byteLength(JSON.stringify(display,null,2))>maxBytes){
      if(delivery)throw Object.assign(new Closed(),{code:'remote_unavailable'})
      throw new Closed()
    }
    signal.throwIfAborted()
    const grant=grants.get(projectId)
    const binding=()=>digest([tool,label,packet,revisions.get(projectId)])
    const expected=binding()
    const decisionIdentity=decisionKey(tool,details)
    const previous=await recovery?.open(details)
    signal.throwIfAborted()
    if(grants.get(projectId)!==grant || !status(projectId).enabled || binding()!==expected)throw new Closed()
    const reopened=previous==='expired' || previous==='interrupted' ||
      !expired.get(projectId)?.cancelled && expired.get(projectId)?.digest===expected
    expired.delete(projectId)
    const planChoice=tool==='factory_decision' && details.status==='awaiting_plan_approval' && details.plan
    const legacy=packet.legacyForm===true || !(interactive || planChoice)
    const approve=tr('Confirmar','Confirm')
    const fields=legacy?{authorize:{type:'boolean',title:tr('Autorizar esta ação','Authorize this action')}}:
      {authorize:{type:'string',title:tr('Decisão','Decision'),enum:[tr('Cancelar','Cancel'),approve]}}
    const suggested=tr('Revisei a ação e o escopo exibidos.','I reviewed the displayed action and scope.')
    if(interactive || planChoice)fields.note={type:'string',title:tr('Motivo da decisão','Decision reason'),default:suggested,minLength:1,maxLength:2000}
    if(guides)guides.forEach((file,index)=>{
      fields['pickGuide'+index]={type:'boolean',default:false,title:tr('Autorizar uma ampliação para ','Allow one extension for ')+file.path}
    })
    if(proposals){
      fields.decision={type:'string',title:tr('Ação sobre as propostas','Proposal action'),enum:['approve','reject','defer']}
      if(proposals.length>1){
        fields.all={type:'boolean',title:tr('Aplicar a ação a todas','Apply action to all')}
        proposals.forEach((p,i)=>{fields['pick'+i]={type:'boolean',title:(i+1)+' · '+p.title.slice(0,120)}})
      }
    }
    const acceptDraft=tr('Aceitar o rascunho fornecido','Accept the supplied draft')
    const useEdited=tr('Usar a resposta editada','Use the edited answer')
    if(answering){
      fields.answerSource={type:'string',title:tr('Origem da resposta','Answer source'),enum:[acceptDraft,useEdited]}
      fields.answer={type:'string',title:tr('Resposta ao planejador','Planner answer'),default:details.text,minLength:1,maxLength:4000}
    }
    const started=clock()
    let response,cancelled=false
    try {
      const pages=pagesOf(decisionMessage(label,display,tr,reopened),tr)
      for(const [index,message] of pages.entries()){
        await verify?.()
        signal.throwIfAborted()
        if(grants.get(projectId)!==grant || !status(projectId).enabled || binding()!==expected)throw new Closed()
        const final=index===pages.length-1
        const properties=final?fields:{next:{type:'boolean',title:tr('Continuar leitura sem autorizar','Continue reading without authorizing')}}
        const timeout=formTimeout-(clock()-started)
        if(timeout<=0)throw new DOMException('Form expired','TimeoutError')
        try {
          response=await server.elicitInput({mode:'form',message,
            requestedSchema:{type:'object',properties,required:Object.keys(properties).filter(key=>!key.startsWith("pick") && key!=="note")}},{signal,timeout})
        }catch(error){
          // A client can advertise forms but reject the elicitation method at runtime.
          if(error?.code===-32601 && delivery)
            throw Object.assign(new Closed(),{code:'remote_method_unavailable'})
          throw error
        }
        signal.throwIfAborted()
        await verify?.()
        signal.throwIfAborted()
        if(clock()-started>=formTimeout)throw new DOMException('Form expired','TimeoutError')
        if(remote && !remotePrompt(tool,details,projectId,packet.client))throw new Closed()
        if(defaults && !defaultsPrompt(tool,details,projectId,packet.client))throw new Closed()
        if(grants.get(projectId)!==grant || !status(projectId).enabled || binding()!==expected)throw new Closed()
        cancelled=['cancel','decline'].includes(response.action) || response.action==='accept' &&
          (final ? response.content?.authorize===(legacy?false:tr('Cancelar','Cancel')) :
            delivery && response.content?.next===false)
        if(response.action!=='accept' || response.content?.[final?'authorize':'next']!==(final&&!legacy?approve:true))throw new Closed()
      }
    }catch(error){
      const timedOut=error.name==='TimeoutError' || error.code===-32001
      await recovery?.close(cancelled?'cancelled':timedOut?'expired':'interrupted')
      if(cancelled && error instanceof Closed && tool && grants.get(projectId)===grant && status(projectId).enabled){
        expired.set(projectId,{tool,digest:expected,decision:decisionIdentity,id:row?.id,revision:row?.revision,
          cancelled:true,until:Math.min(clock()+formTimeout,grant.until)})
        if(delivery)error.code='remote_cancelled'
      }
      if(signal?.aborted || ['TimeoutError','AbortError'].includes(error.name) || error.code===-32001){
        // A fresh tool preview and a fresh human response are always required.
        if(tool && grants.get(projectId)===grant && status(projectId).enabled)
          expired.set(projectId,{tool,digest:expected,decision:decisionIdentity,id:row?.id,revision:row?.revision,until:Math.min(clock()+formTimeout,grant.until)})
        if(delivery && (signal?.aborted || error.name==='AbortError'))
          throw new DOMException('Form interrupted','AbortError')
        throw new DOMException('Form expired','TimeoutError')
      }
      throw error
    }
    if(interactive || planChoice){
      const {note=suggested,decision,all}=response.content
      if(typeof note!=='string' || !note.trim() || note.length>2000 || secret.test(note))throw new Closed()
      if(guides)return {note:note.trim(),paths:guides.filter((file,index)=>response.content['pickGuide'+index]===true).map(file=>file.path)}
      if(!proposals)return {note:note.trim()}
      const ids=proposals.filter((p,i)=>proposals.length===1 || all===true || response.content['pick'+i]===true).map(p=>p.id)
      if(!ids.length || !fields.decision.enum.includes(decision))throw new Closed()
      return {ids,decision,note:note.trim()}
    }
    if(answering){
      const {answer,answerSource}=response.content
      if(typeof answer!=='string' || !answer.trim() || answer.length>4000 || secret.test(answer))throw new Closed()
      if(answerSource===acceptDraft){
        if(answer!==details.text)throw new Closed()
      }else if(answerSource===useEdited){
        if(answer.trim()===details.text.trim())throw new Closed()
      }else throw new Closed()
      return {answer}
    }
    return true
  }
  async function input(projectId,label,options,signal,tr,verify){
    const grant=grants.get(projectId)
    const started=clock()
    await verify()
    if(!grant || grants.get(projectId)!==grant || !status(projectId).enabled || secret.test(label) ||
      Buffer.byteLength(label)>8000)throw new Closed()
    const value={type:'string',title:tr('Valor para a próxima prévia','Value for the next preview'),minLength:1,maxLength:4000}
    if(options?.choices){
      value.enum=options.choices.map(([key])=>key)
      value.enumNames=options.choices.map(([,name])=>name)
    }else if(options?.initial)value.default=String(options.initial)
    const response=await server.elicitInput({mode:'form',message:label+'\n'+projectId+'\n'+
      tr('Esta entrada não autoriza a operação. Confira a confirmação seguinte.','This input does not authorize the operation. Review the next confirmation.'),
      requestedSchema:{type:'object',properties:{value},required:['value']}},{signal,timeout:formTimeout})
    signal.throwIfAborted()
    await verify()
    const result=response.content?.value
    if(clock()-started>=formTimeout || grants.get(projectId)!==grant || !status(projectId).enabled ||
      response.action!=='accept' || typeof result!=='string' || !result.trim() || result.length>4000 ||
      secret.test(result) || value.enum && !value.enum.includes(result))throw new Closed()
    return result.trim()
  }
  return {status,guard,set,sync,authorization,confirm,input,answer,recover,expiredFor}
}
