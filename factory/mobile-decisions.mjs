import {secret} from '../src/workspace-context.mjs'
import {digest} from '../src/files.mjs'
import {Closed} from './local-dialog.mjs'

export const formTimeout=15*60*1000
const startTools=['factory_create','factory_resume','factory_decision']

export function mobilePrompt(tool,details){
  return Boolean(details && (
    tool==='factory_change_model' && details.modelChange ||
    tool==='factory_create' && details.base?.digest ||
    startTools.includes(tool) && details.startDigest && details.notice ||
    tool==='factory_answer' && details.stage==='plan' && details.status==='awaiting_answers' ||
    tool==='factory_revise_plan' && details.plan?.digest && details.input?.digest===details.plan.digest ||
    tool==='factory_decision' && (details.interactive==='contract' && details.status==='awaiting_plan_approval' && details.digest && details.feedback || details.plan && details.status==='awaiting_plan_approval' ||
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
  const limits=selected.limits || details.limits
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
    details.questions?.length && tr('Perguntas','Questions')+' · '+JSON.stringify(details.questions),
    providers.length && tr('Provedores','Providers')+' · '+providers.join(', '),
    selected.conduct && tr('Condução','Conduct')+' · '+selected.conduct,
    limits?.maxCallsPerProvider && tr('Chamadas por provedor','Calls per provider')+' · '+limits.maxCallsPerProvider,
    limits?.tokens && tr('Limite de tokens','Token limit')+' · '+limits.tokens,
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

// A trusted interactive client is authorized locally, per connection and project.
// No approval argument is accepted from the model or persisted between sessions.
export function mobileDecisions(server,clock=Date.now) {
  const grants=new Map()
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
  const supported=()=>Boolean(server.getClientCapabilities()?.elicitation?.form)
  function status(projectId){
    const until=grants.get(projectId)?.until
    const pending=expired.get(projectId)
    if(pending && pending.until<=clock())expired.delete(projectId)
    const enabled=supported() && until>clock()
    return {supported:supported(),enabled,...(until>clock() && {until}),
      ...(enabled && expired.has(projectId) && {reopen:{tool:pending.tool,until:pending.until}})}
  }
  function set(projectId,enabled){
    expired.delete(projectId)
    if(enabled && supported())grants.set(projectId,{until:clock()+8*3600000})
    else {grants.delete(projectId);forget(projectId)}
    return status(projectId)
  }
  async function confirm(label,packet,signal,tr,tool){
    const {projectId,details}=packet
    const answering=details.status==='awaiting_answers' && details.stage==='plan' &&
      Array.isArray(details.questions) && details.questions.length && details.preview?.startDigest && details.text
    const pinned=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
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
    const proposals=interactive==='proposals'?details.proposals:null
    if(interactive==='proposals' && (!Array.isArray(proposals) || !proposals.length || proposals.length>100 ||
      proposals.some(p=>!pinned(p.digest) || !p.id || !Array.isArray(p.changes))))throw new Closed()
    const selection=modelChange || answering || workspace || start || interactive ? {digest:digest(packet)} : details.plan || details.proposal
    const text=JSON.stringify(packet,null,2)
    // File proposals include both complete versions. Keep the per-page limit unchanged.
    const proposal=tool==='factory_decision' && details.status==='awaiting_changes_approval' &&
      details.proposal?.digest && !details.plan && Array.isArray(details.proposal.changes)
    const display=proposals?{...packet,details:{...details,proposals:proposals.map(({id,title,digest,reason,changes})=>
      ({id,title,digest,reason,changes:changes.map(displayChange)}))}}:packet
    const maxBytes=proposals?4194304:proposal?256000:96000
    if(!status(projectId).enabled || !selection?.digest || (!workspace && !start && !details.operatorDigest) ||
        secret.test(text) || Buffer.byteLength(JSON.stringify(display,null,2))>maxBytes)throw new Closed()
    signal.throwIfAborted()
    const grant=grants.get(projectId)
    const binding=()=>digest([tool,label,packet])
    const expected=binding()
    const reopened=expired.get(projectId)?.digest===expected
    expired.delete(projectId)
    const fields={authorize:{type:'boolean',title:tr('Autorizar esta ação','Authorize this action')}}
    if(interactive)fields.note={type:'string',title:tr('Motivo da decisão','Decision reason'),minLength:1,maxLength:2000}
    if(proposals){
      fields.decision={type:'string',title:tr('Ação sobre as propostas','Proposal action'),enum:['approve','reject','defer']}
      if(proposals.length>1){
        fields.all={type:'boolean',title:tr('Aplicar a ação a todas','Apply action to all')}
        proposals.forEach((p,i)=>{fields['pick'+i]={type:'boolean',title:(i+1)+' · '+p.title.slice(0,120)}})
      }
    }
    if(answering)fields.answer={type:'string',title:tr('Resposta ao planejador','Planner answer'),default:details.text,minLength:1,maxLength:4000}
    const started=clock()
    let response
    try {
      const pages=pagesOf(decisionMessage(label,display,tr,reopened),tr)
      for(const [index,message] of pages.entries()){
        const final=index===pages.length-1
        const properties=final?fields:{next:{type:'boolean',title:tr('Continuar leitura sem autorizar','Continue reading without authorizing')}}
        const timeout=formTimeout-(clock()-started)
        if(timeout<=0)throw new DOMException('Form expired','TimeoutError')
        response=await server.elicitInput({mode:'form',message,
          requestedSchema:{type:'object',properties,required:Object.keys(properties).filter(key=>!key.startsWith("pick"))}},{signal,timeout})
        signal.throwIfAborted()
        if(clock()-started>=formTimeout)throw new DOMException('Form expired','TimeoutError')
        if(grants.get(projectId)!==grant || !status(projectId).enabled || binding()!==expected ||
            response.action!=='accept' || response.content?.[final?'authorize':'next']!==true)throw new Closed()
      }
    }catch(error){
      if(signal?.aborted || ['TimeoutError','AbortError'].includes(error.name) || error.code===-32001){
        // A fresh tool preview and a fresh human response are always required.
        if(tool && grants.get(projectId)===grant && status(projectId).enabled)
          expired.set(projectId,{tool,digest:expected,until:Math.min(clock()+formTimeout,grant.until)})
        throw new DOMException('Form expired','TimeoutError')
      }
      throw error
    }
    if(interactive){
      const {note,decision,all}=response.content
      if(typeof note!=='string' || !note.trim() || note.length>2000 || secret.test(note))throw new Closed()
      if(!proposals)return {note:note.trim()}
      const ids=proposals.filter((p,i)=>proposals.length===1 || all===true || response.content['pick'+i]===true).map(p=>p.id)
      if(!ids.length || !fields.decision.enum.includes(decision))throw new Closed()
      return {ids,decision,note:note.trim()}
    }
    if(answering){
      const answer=response.content.answer
      if(typeof answer!=='string' || !answer.trim() || answer.length>4000 || secret.test(answer))throw new Closed()
      return {answer}
    }
    return true
  }
  return {status,set,confirm,answer,recover}
}
