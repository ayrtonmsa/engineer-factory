import {setup} from './guided-setup.mjs'
import {Closed,withDialogContext,data,ui,command,dialog,tr,choose,info} from './local-dialog.mjs'
import {clientMenu} from './client-setup.mjs'
import {operatorActions} from './operator-actions.mjs'
import {execFileSync} from 'node:child_process'
import {existsSync, readFileSync, realpathSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

async function main() {
  const requested = process.argv[2]
  ui.language((await command('factory.setup-status')).locale)
  if (!requested && !existsSync(join(data,'clients','seen.json'))) {
    // Closing the read-only connection summary finishes this step. Cancelling
    // the picker or a consent dialog still exits without any further prompts.
    const firstUse={...ui,text(value){
      try { ui.text(value) }
      catch(error){ if(!(error instanceof Closed))throw error }
    }}
    await clientMenu(data,firstUse,true)
    return setup(command,ui,operatorActions(command,ui))
  }
  const projects = await command('factory.projects',requested?{projectId:process.env.ENGINEER_FACTORY_PROJECT}:{})
  const actions = operatorActions(command,ui,{foreground:!requested})
  if(requested && !projects.some(project => project.id === process.env.ENGINEER_FACTORY_PROJECT)) throw Error()
  let projectId = requested ? process.env.ENGINEER_FACTORY_PROJECT : choose(tr('Escolha o projeto','Choose a project'),[
    ['setup',tr('Configuração inicial, contas, projetos e avisos','Setup, accounts, projects and alerts')],
    ['inbox',tr('Pendências e resultados','Inbox and results')],
    ['isolation',tr('Verificar isolamento dos testes','Check test isolation')],
    ['receipts',tr('Resultados de testes sintéticos anteriores','Past synthetic test results')],
    ['connect',tr('Conectar ou verificar assinatura','Connect or check subscription')],
    ['new',tr('Cadastrar pasta Git','Register Git folder')],
    ['sample',tr('Criar projeto de exemplo','Create example project')],
    ['self',tr('Verificar instalação e skills da Factory','Check Factory installation and skills')],
    ['clients',tr('Conectar ou gerenciar assistentes','Connect or manage assistants')],
    ...projects.map(p=>[p.id,p.name+' · '+p.repository]),
  ])
  if(!requested && projectId==='setup')return setup(command,ui,actions)
  if(!requested && projectId==='inbox'){
    const rows=[]
    for(const project of projects)for(const row of await command('factory.inbox',{projectId:project.id}))rows.push({...row,project:project.name})
    if(!rows.length)return info(tr('Nenhuma pendência ou entrega.','No pending actions or results.'))
    rows.sort((a,b)=>Number(b.unread)-Number(a.unread)||b.updatedAt.localeCompare(a.updatedAt))
    const id=choose(tr('Pendências e resultados','Inbox and results'),rows.map(r=>[r.id,(r.unread?'● ':'')+r.project+' · '+r.title+' · '+r.next]))
    const row=rows.find(r=>r.id===id)
    ui.show(row)
    await command('factory.acknowledge',{projectId:row.projectId,id,revision:row.revision})
    if(row.url)ui.open(row.url)
    return
  }
  if(!requested && projectId==='clients')return clientMenu(data,ui)
  if(!requested && projectId==='self')return ui.show(await command('factory.self-register'))
  if(!requested && projectId==='isolation'){
    let {available}=await command('verification.status')
    const installer='/opt/engineer-factory/libexec/enable-isolation'
    if(!available && process.execPath==='/opt/engineer-factory/bin/node' && existsSync(installer) &&
      readFileSync('/etc/os-release','utf8').includes('VERSION_ID="24.04"')){
      const option=choose(tr('O teste de isolamento falhou','Isolation check failed'),[
        ['close',tr('Manter bloqueado','Keep blocked')],
        ['prepare',tr('Configurar perfil AppArmor local com autenticação','Configure a local AppArmor profile with authentication')],
      ])
      if(option==='prepare'){
        ui.confirm(tr('Autorizar a instalação do perfil','Authorize profile installation'),{
          executable:'/opt/engineer-factory/libexec/bwrap',
          effect:tr('Permite criar namespaces com esta cópia do Bubblewrap para todos os usuários desta máquina. A restrição global permanece ativa.',
            'Allows namespace creation with this Bubblewrap copy for all local users. The global restriction stays enabled.'),
          profile:readFileSync('/opt/engineer-factory/libexec/isolation-profile','utf8'),
        })
        execFileSync('/usr/bin/pkexec',[installer],{stdio:'ignore',timeout:120000})
        available=(await command('verification.status')).available
      }
    }
    return info(available
      ? tr('O Bubblewrap executou o teste básico sem rede. Cada projeto precisa validar suas próprias dependências.',
        'Bubblewrap passed the basic offline check. Each project still needs its own dependency checks.')
      : tr('Verificação isolada indisponível. Peça ao administrador que confira o Bubblewrap e as permissões do AppArmor. Os testes isolados permanecem bloqueados.',
        'Isolation unavailable. Ask your administrator to check Bubblewrap and AppArmor permissions. Isolated tests remain blocked.'))
  }
  if(!requested && projectId==='receipts'){
    const {pilot}=await command('factory.overview')
    if(!pilot.length)return info(tr('Sem resultados registrados.','No results recorded.'))
    const rows=pilot.map(item=>[
      item.provider+' · '+item.case+' · '+item.startedAt,
      item.outcome || item.reason || item.status,
      item.answer?.verdict || '',
      item.answer?.evidence || '',
    ].filter(Boolean).join('\n'))
    return dialog(['--text-info','--width=900','--height=680'],rows.join('\n\n'))
  }
  if(!requested && projectId==='connect') return actions.connect()
  if(projectId==='new'){
    const repository=realpathSync(dialog(['--file-selection','--directory']))
    if(!existsSync(join(repository,'.git'))){
      info(tr('Pasta sem Git. Você pode criar um exemplo privado separado.','Folder without Git. You can create a separate private example.'))
      projectId='sample'
    } else {
      const existing=projects.find(p=>p.repository===repository)
      if(existing) projectId=existing.id
      else {
        const source=choose(tr('Fonte de instruções','Instruction source'),[
          ['repo',tr('Pasta do projeto','Project folder')],['external',tr('Outra pasta','External folder')],
        ])
        const instructionsRoot=source==='external'?realpathSync(dialog(['--file-selection','--directory'])):repository
        if(!existsSync(join(instructionsRoot,'AGENTS.md'))) return info(tr('A fonte precisa de AGENTS.md','The source requires AGENTS.md'))
        ui.confirm(tr('Cadastrar projeto e fonte de instruções','Register project and instruction source'),{repository,instructionsRoot})
        projectId=(await command('project.save',{repository,instructionsRoot})).id
      }
    }
  }
  if(projectId==='sample' && !requested) {
    const preview=await command('project.example-preview')
    ui.confirm(tr('Criar repositório privado com um commit local e alterações de exemplo','Create private example repository with one local commit and sample changes'),preview)
    projectId=(await command('project.example-create',{confirm:true,digest:preview.digest})).id
  }
  const projectName=projects.find(item=>item.id===projectId)?.name || projectId
  const activities=await command('factory.activities',{projectId,detail:true})
  const manage=id=>{
    const row=activities.find(item=>item.id===id)
    return withDialogContext([projectName,row?.title,id.slice(0,8),row?.stage],()=>actions.manage(projectId,id))
  }
  if (requested) {
    let id
    if (requested === '--settings') {
      await withDialogContext([projectName,tr("Configuração","Settings")],()=>actions.settings(projectId))
      process.stdout.write(JSON.stringify({projectId}))
      return
    }
    if (requested === '--manage') {
      if(!activities.some(row=>row.id===process.argv[3])) throw Error()
      id = await manage(process.argv[3])
    } else if (requested === '--request-review' || requested === '--request-feature') {
      const source=requested==='--request-feature'
        ? choose(tr('Origem','Source'),[['feature',tr('Objetivo local','Local goal')],['issue','Jira / Linear']])
        : choose(tr('Origem','Source'),[['code-review',tr('Checkout local','Local checkout')],['pr','GitHub PR']])
      id = await withDialogContext([projectName,source],()=>actions.create(projectId,source))
    } else throw Error()
    if(id) process.stdout.write(JSON.stringify({id,projectId}))
    return
  }
  const choice=choose(tr('Atividade','Activity'),[
    ['new',tr('Revisão somente leitura · Quality + Code Review','Read-only review · Quality + Code Review')],
    ['pr','GitHub PR · Quality + Code Review'],['issue','Jira / Linear · '+tr('Implementação','Implementation')],
    ['merge-conflict',tr('Resolver conflitos de merge','Resolve merge conflicts')],
    ['pr-fix',tr('Resolver comentários de PR','Address PR feedback')],
    ['feature',tr('Implementação em ambiente isolado','Implementation in an isolated workspace')],
    ['settings',tr('Provedores, skills, fluxos e manutenção','Providers, skills, flows and maintenance')],
    ['mcp',tr('Conexão MCP deste projeto','MCP connection for this project')],
    ...activities.map(row=>[row.id,row.status+' · '+row.title+' · '+row.id]),
  ])
  if(choice==='settings') return withDialogContext([projectName,tr('Configuração','Settings')],()=>actions.settings(projectId))
  if(choice==='mcp'){
    const config={command:process.execPath,args:[join(import.meta.dirname,'operator-mcp.mjs'),'--interactive'],
      env:{ENGINEER_FACTORY_DATA:data,ENGINEER_FACTORY_PROJECT:projectId}}
    dialog(['--text-info','--width=780','--height=400'],JSON.stringify(config,null,2))
    return
  }
  let id = choice
  if (['new','feature','issue','pr','pr-fix','merge-conflict'].includes(choice)) {
    id = await withDialogContext([projectName,choice],()=>actions.create(projectId,choice==='new'?'code-review':choice))
    if (!id) return
  } else {
    const row=activities.find(item=>item.id===choice)
    if(!row) return
    const option=choose(row.status+' · '+row.id,[
      ['inspect',tr('Consultar relatório','Read report')],
      ...(row.status==='ready_for_manual_review'?[
        ['prepare',tr('Preparar dependências do verificador','Prepare verifier dependencies')],
        ['verify',tr('Verificar cópia limpa sem rede','Verify a clean copy offline')],
        ['evidence',tr('Última verificação independente','Latest independent verification')]]:[]),
      ['replay',tr('Conferir histórico sem executar','Inspect history without running')],
      ['manage',tr('Iniciar, retomar, interromper ou responder à etapa','Start, resume, stop or respond to the current stage')],
      ['revoke',tr('Revogar autorizações locais de retomada','Revoke local resume authorizations')],
    ])
    if(option==='evidence')return ui.show(await command('verification.report',{projectId,id}))
    if(option==='prepare'){
      const args={id,independent:true}
      const preview=await command('task.install-preview',args)
      if(!preview.independent || preview.taskId!==id)throw Error()
      ui.confirm(tr('Autorizar a instalação privada com rede e sem scripts','Allow private installation with network and scripts disabled'),preview)
      const result=await command('task.install-approve',{...args,digest:preview.digest,note:'Operator approved private verifier dependencies'})
      return ui.show(result)
    }
    if(option==='verify'){
      const preview=await command('verification.preview',{projectId,id})
      if(!preview.checks.length)return ui.show(preview)
      ui.confirm(tr('Executar verificações isoladas sem rede','Run isolated checks offline'),preview)
      return ui.show(await command('verification.run',{projectId,id,digest:preview.digest,confirm:true}))
    }
    if(option==='replay')return ui.show(await command('task.replay',{id}))
    if(option==='revoke') {
      await command('task.local-revoke',{id,projectId})
      return info(tr('Autorização de retomada revogada.','Resume authorization revoked.'))
    }
    if(option==='manage' && !await manage(id))return
  }
  let progress
  for(let i=0;i<15;i++){
    progress=await command('task.progress',{id})
    if(!['queued','running'].includes(progress.status))break
    await delay(1000)
  }
  const {reviewReport,usage,limits}=await command('task.report',{id})
  const analysis=['completed','ready_for_manual_review','incomplete'].includes(progress.status)
    ?await command('product.improvements',{projectId,id}):null
  const completion=analysis?.completion
  const unknown=tr('desconhecido','unknown')
  const summary=completion?[
    tr('Análise local da conclusão','Local completion analysis'),
    tr('Reservas registradas','Recorded reservations')+' '+completion.calls+' · '+tr('Interrupções','Interruptions')+' '+completion.interruptions,
    tr('Tempo observado','Elapsed time')+' '+(completion.elapsedSeconds===null?unknown:completion.elapsedSeconds+' s'),
    tr('Etapas repetidas','Repeated stages')+' '+completion.repeatedStages+' · '+tr('Na mesma revisão','On the same revision')+' '+completion.repeatedRevision,
    tr('Decisões repetidas','Repeated decisions')+' '+completion.repeatedDecisions+' · '+tr('Ferramentas ausentes','Missing tools')+' '+completion.missingTools,
    tr('Tentativas previstas','Projected attempts')+' '+(completion.comparison.minimumAttempts??unknown)+'–'+(completion.comparison.projectedAttempts??unknown),
    tr('Tokens adicionais previstos','Projected additional tokens')+' '+(completion.comparison.low??unknown)+'–'+(completion.comparison.high??unknown)+
      ' · '+tr('Observados','Observed')+' '+(completion.comparison.additional??unknown),
    ...(completion.comparison.uncertain?[tr('Estimativa incerta','Uncertain estimate')]:[]),
    ...analysis.observations.slice(0,3).map(item=>item.title+' · '+item.occurrences+' · '+item.suggestion+' '+item.validation),
    analysis.limitation,
  ]:[]
  const recorded=usage && limits ? [
    tr('Tokens contabilizados','Counted tokens')+' '+usage.budgetTokens+' / '+(limits.tokens==='unlimited'?tr('Sem limite de tokens da atividade','No activity token limit'):limits.tokens)+' ('+usage.tokenBasis+')',
    tr('Entrada em cache registrada','Recorded cached input')+' '+usage.cached,
    ...(limits.tokens!=='unlimited' && usage.budgetTokens>limits.tokens ? [tr('O uso ultrapassou o limite. A verificação ocorre entre chamadas.',
      'Usage exceeded the limit. The check occurs between calls.')] : []),
    tr('Custo monetário indisponível.','Monetary cost unavailable.'),
  ] : []
  dialog(['--text-info','--width=800','--height=600'],[id,progress.status,...recorded,...summary,reviewReport?.markdown || tr('Relatório indisponível. Reabra para acompanhar.','No report yet. Reopen to check progress.')].join('\n'))
}
try { await main() }
catch (error) {
  if(error instanceof Closed) process.exit(0)
  const message={
    reason_required:tr('Informe o motivo da decisão. Nenhuma decisão foi enviada.','Enter a decision reason. No decision was submitted.'),
    service_unavailable:tr('Serviço local indisponível. Confira o estado da atividade ao reconectar.','Local service unavailable. Inspect the activity when reconnected.'),
    scope_required:tr('Confira o acesso ao projeto e a sessão local.','Check project access and the local session.'),
    changed:tr('Solicitação recusada. Confira a versão atual da atividade e os campos obrigatórios.','Request declined. Check the current activity and required fields.')
  }[error.code]
  dialog(['--error','--no-markup','--text='+(message || tr('Confira o estado da atividade antes de repetir a operação.','Inspect activity status before repeating the operation.'))])
  process.exitCode=1
}
