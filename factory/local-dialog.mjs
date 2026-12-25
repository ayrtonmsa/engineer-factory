import {AsyncLocalStorage} from 'node:async_hooks'
import http from 'node:http'
import {json} from 'node:stream/consumers'
import {desktopLogin} from './pilot.mjs'
import {execFileSync,spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {remoteCommand,remoteErrors,remoteWriteCommands} from './assistant-remote.mjs'

export class Closed extends Error {}
const data = process.env.ENGINEER_FACTORY_DATA || process.env.ENGINEER_LOOP_DATA || resolve(import.meta.dirname,'../.data')
let en = false
const tr = (pt, english) => en ? english : pt
const context=new AsyncLocalStorage()
export function withDialogContext(parts,action){
  const title=parts.filter(Boolean).map(part=>String(part).replace(/[\x00-\x1f\x7f]/g,' ').slice(0,80)).join(' · ')
  return context.run(title,action)
}
function desktopPrompt(){
  // Share one native decision slot across desktop and stdio clients. Exec keeps cancellation tied to Zenity.
  const title=['Engineer Factory',context.getStore()].filter(Boolean).join(' · ')
  return ['/usr/bin/flock','--no-fork','--timeout','240',join(data,'dialog.lock'),'/usr/bin/zenity','--title='+title]
}
function dialog(args, input) {
  try {
    const dialogArgs=[...desktopPrompt(),...args]
    // Some stdio clients pass a minimal environment without the graphical session.
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      dialogArgs.unshift('/usr/bin/systemd-run','--user','--quiet','--wait','--collect','--pipe')
    }
    const [binary,...params]=dialogArgs
    const output=execFileSync(binary,params,{encoding:'utf8',input,stdio:['pipe','pipe','ignore']})
    return args.includes('--editable')?output:output.trimEnd()
  } catch (error) {
    if (error.status === 1) throw new Closed()
    throw error
  }
}
function info(text) { dialog(['--info','--no-markup','--text='+text]) }
function choose(text, items) {
  return dialog(['--list','--width=620','--height=350','--text='+text,'--column=ID','--column=','--hide-column=1','--print-column=1','--',...items.flat()])
}
export async function commandError(response,command,input){
  if(response.status===400 && input?.assistantClient && remoteCommand(command,input)){
    const body=await response.json().catch(()=>null)
    if(typeof body?.error==='string' && Object.hasOwn(remoteErrors,body.error))return body.error
    if(body?.error==='Unknown application command.')return 'remote_support'
    if(['Mobile authorization changed. Review a fresh form.','Mobile connection or project changed.',
      'Use the originating administrative connection.','Administrative connection or project access changed.'].includes(body?.error))return 'remote_origin'
    // The service also returns HTTP 400 when journal persistence fails after a write.
    return remoteWriteCommands.includes(command)?'remote_uncertain':'remote_changed'
  }
  const defaults=['settings.activity-preview','settings.activity-apply','full-auto.status','full-auto.preview','full-auto.enable','full-auto.disable']
  if(response.status===400 && defaults.includes(command)){
    const body=await response.json().catch(()=>null)
    if(body?.error==='Unknown application command.' ||
      (command==='settings.activity-preview' && input?.limits?.tokens==='unlimited' &&
        body?.error==='Activity limit outside supported bounds.'))return 'unsupported'
  }
  return response.status>=500?'service_unavailable':response.status===401 || response.status===403?'scope_required':'changed'
}
// Allow the maximum 180-minute investigation plus time to return its receipt.
export const plannerResearchTimeout=181*60_000

function researchRequest(url,{headers,body,signal}){
  // Use a single loopback request without fetch's shorter response-header deadline.
  return new Promise((resolve,reject)=>{
    const request=http.request(url,{method:'POST',headers,signal,agent:false},response=>{
      const status=response.statusCode
      if(status!==200)response.resume()
      resolve({ok:status===200,status,json:()=>json(response)})
    })
    request.once('error',reject)
    request.end(body)
  })
}

async function command(command,input={},requestSignal) {
  if(command.startsWith('factory.archive-')){
    const {archiveCommand}=await import('./recovery-archive.mjs')
    return archiveCommand(data,command,input)
  }
  const {origin,token} = JSON.parse(readFileSync(join(data,'session.json')))
  if(!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)) throw Error()
  const research=command==='planner.research'
  const send=research?researchRequest:fetch
  const remoteTests=command==='task.tests.run' && input.assistantClient && input.mode==='isolated' && input.runTriage===false
  const timeout=AbortSignal.timeout(research?plannerResearchTimeout:remoteTests?900000:['verification.run','git.suggest','git.commit','workspace.cleanup-apply'].includes(command)?1950000:command==='task.local-start'?360000:command==='task.install-approve'?350000:['source.import','git.prepare-imported-pr','task.create','task.delivery-check','task.delivery-close-preview','task.delivery-close'].includes(command)?150000:30000)
  const signal=remoteTests && requestSignal?AbortSignal.any([requestSignal,timeout]):timeout
  const response = await send(origin+'/api/command',{method:'POST',redirect:'error',signal,
    // A blocking native dialog can outlive the local server's idle connection.
    headers:{'Content-Type':'application/json','X-Engineer-Token':token,Connection:'close'},body:JSON.stringify({command,input})}).catch(error=>{
    if(!['TimeoutError','AbortError'].includes(error.name))error.code='service_unavailable'
    throw error
  })
  if (!response.ok) {
    const code=await commandError(response,command,input)
    throw Object.assign(new Error(code),{code})
  }
  return response.json()
}
export function providerDialog({mode,preview,locale,minutes,technicalAvailable=false},signal,launch=spawn) {
  signal.throwIfAborted()
  const tr = (pt,en)=>locale==='en'?en:pt
  const technicalResume = mode === 'technical-resume'
  const resume = mode === 'resume' || technicalResume
  const technical = mode==='offer' && technicalAvailable ? tr('Enviar e permitir uma recuperação técnica','Send and allow one technical recovery') : null
  const ordinary = tr('Enviar contexto uma vez','Send context once')
  const extra = mode === 'offer' ? tr('Enviar e autorizar uma retomada','Send and allow one resume')
    : resume ? tr('Revogar','Revoke') : null
  const label = resume ? tr('Retomar Quality','Resume Quality') : ordinary
  const notice = preview.selection?.limits?.tokens==='unlimited'
    ? tr('O envio inclui objetivo, instruções, evidências, alterações e arquivos acessíveis na cópia exibida. Sem limite de tokens da atividade. Os demais limites continuam valendo. O volume registrado não indica preço.',
      'Sending includes the goal, instructions, evidence, changes and accessible files in the displayed checkout. No activity token limit. Other limits still apply. Recorded volume does not indicate price.')
    : tr('O envio inclui objetivo, instruções, evidências, alterações e arquivos acessíveis na cópia exibida. Os limites são conferidos entre chamadas. Uma chamada em curso pode exceder o limite de tokens. O volume registrado não indica preço.',
    'Sending includes the goal, instructions, evidence, changes and accessible files in the displayed checkout. Limits are checked between calls. A running call can exceed the token limit. Recorded volume does not indicate price.')
  const scope = technicalResume ? tr('Retomar Quality uma vez após bloqueio local comprovado antes do envio. A reserva anterior permanece contabilizada. Cancelar encerra a autorização.',
    'Resume Quality once after a verified local stop before sending. The earlier reservation remains counted. Cancelling ends authorization.')
    : resume ? tr('Retomar agora a mesma etapa Quality após falha de capacidade, consumindo a autorização única. Cancelar encerra a autorização.',
    'Resume the same Quality stage now after a capacity failure, consuming the one-time authorization. Cancelling ends authorization.')
    : mode === 'offer' ? tr(`Opcional: após aprovação do plano e da delegação, permitir uma única retomada explícita de Quality nesta atividade durante ${minutes} minutos, nesta sessão, com a mesma conta local Codex, modelo, ambiente, entrada e limites. Sem repetição automática. Revogue no menu da atividade ou encerre o serviço.`,
      `Optional: after plan and delegation approval, allow one explicit Quality resume for this activity for ${minutes} minutes in this session, with the same local Codex account, model, workspace, input and limits. No automatic retry. Revoke from the activity menu or stop the service.`) : ''
  const args = [...desktopPrompt(),'--text-info','--width=900','--height=680',
    '--ok-label='+label,'--cancel-label='+tr('Cancelar','Cancel'),...(extra?['--extra-button='+extra]:[]),
    ...(technical?['--extra-button='+technical]:[])]
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
    args.unshift('/usr/bin/systemd-run','--user','--quiet','--wait','--collect','--pipe','--property=RuntimeMaxSec=300')
  return new Promise((resolve,reject)=>{
    const child=launch(args[0],args.slice(1),{stdio:['pipe','pipe','ignore'],signal})
    let output=''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',chunk=>{output=(output+chunk).slice(0,256)})
    child.once('error',reject)
    child.stdin.once('error',reject)
    child.once('close',code=>{
      if (signal.aborted) return reject(new Closed())
      if (code===1 && technical && output.trim()===technical) return resolve('technical')
      if (code===1 && extra && output.trim()===extra) return resolve(resume?'revoke':'allow')
      if (code===0 && !output.trim()) return resolve(resume?'resume':'send')
      resolve('cancel')
    })
    const forecast=preview.projection
    const warning=forecast?.warning?tr('A previsão pode ultrapassar o orçamento. Revise os limites antes de enviar.','Projected usage may exceed the budget. Review the limits before sending.'):''
    const estimate=forecast?tr('Tentativas acumuladas previstas','Projected cumulative attempts')+' '+forecast.minimumAttempts+'–'+forecast.projectedAttempts+
      ' · '+tr('Tokens contabilizados','Counted tokens')+' '+forecast.countedTokens+
      ' · '+tr('Tokens adicionais','Additional tokens')+' '+forecast.tokens.low+'–'+(forecast.tokens.high??tr('desconhecido','unknown'))+
      ' · '+tr('Etapas com amostras','Sampled stages')+' '+forecast.rows.filter(row=>row.sample).length+'/'+forecast.rows.length+
      (forecast.tokens.uncertain?' · '+tr('Estimativa incerta','Uncertain estimate'):''):''
    const technicalScope=technical?tr(`A opção técnica permite uma retomada explícita durante ${minutes} minutos se a conferência final do cliente impedir o envio de Quality. Exige a mesma instalação, versão, conta, entrada, plano e orçamento. Revogue no menu da atividade.`,
      `The technical option permits one explicit resume for ${minutes} minutes if final client verification prevents sending Quality. The installation, version, account, input, plan and budget must match. Revoke from the activity menu.`):''
    child.stdin.end([warning,estimate,notice,scope,technicalScope,JSON.stringify(preview,null,2)].filter(Boolean).join('\n\n'))
  })
}

export function confirmDialog(label,packet,signal,launch=spawn){
  signal.throwIfAborted()
  const args=[...desktopPrompt(),'--text-info','--width=900','--height=680','--checkbox='+label]
  if(!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
    args.unshift('/usr/bin/systemd-run','--user','--quiet','--wait','--collect','--pipe','--property=RuntimeMaxSec=300')
  return new Promise((resolve,reject)=>{
    const child=launch(args[0],args.slice(1),{stdio:['pipe','ignore','ignore'],signal})
    child.on('error',reject)
    child.stdin.on('error',reject)
    child.once('close',code=>{
      if(signal.aborted || code!==0)reject(new Closed())
      else resolve(true)
    })
    child.stdin.end(JSON.stringify(packet,null,2))
  })
}
const ui = {
    open:url=>execFileSync('/usr/bin/xdg-open',[url],{stdio:'ignore',timeout:15000}),
    tr,choose,info,login:desktopLogin,
    language:locale=>{en=locale==='en'},
    multi:(text,rows)=>dialog(['--list','--checklist','--width=840','--height=520','--text='+text,'--column=','--column=ID','--column='+tr('Item','Item'),'--column='+tr('Detalhes','Details'),'--hide-column=2','--print-column=2','--separator=|','--',...rows.flatMap(row=>['FALSE',...row])]).split('|').filter(Boolean),
    folder:()=>dialog(['--file-selection','--directory']),
    edit:value=>dialog(['--text-info','--editable','--width=860','--height=640'],value),
    text:value=>dialog(['--text-info','--width=820','--height=490'],value),
    show:value=>dialog(['--text-info','--width=900','--height=680'],JSON.stringify(value,null,2)),
    entry:(text,value='')=>dialog(['--entry','--no-markup','--text='+text,'--entry-text='+value]),
    confirm(label,packet) {
      dialog(['--text-info','--width=900','--height=680','--checkbox='+label],JSON.stringify(packet,null,2))
      return true
    },
  }
export {data,ui,command,dialog,tr,choose,info}
