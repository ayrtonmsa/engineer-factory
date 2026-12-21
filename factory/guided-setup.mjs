import {existsSync,lstatSync,readdirSync,realpathSync} from 'node:fs'
import {basename,join} from 'node:path'
import {assert,digest,git} from '../src/files.mjs'
import {Closed} from './local-dialog.mjs'

function directory(path) {
  return lstatSync(path,{throwIfNoEntry:false})?.isDirectory()
}

export function discoverProjects(parent,known) {
  const root=realpathSync(parent)
  const result=[]
  for(const item of readdirSync(root,{withFileTypes:true})) {
    if(!item.isDirectory() || /(^\.|(?:^|[-_. ])(?:backup|preservation|archive|tmp|copy)(?:$|[-_. ]))/i.test(item.name)) continue
    const repository=join(root,item.name)
    if(!directory(join(repository,'.git')))continue
    try {
      if(realpathSync(git(repository,['rev-parse','--show-toplevel']))!==repository)continue
      git(repository,['rev-parse','--verify','HEAD^{commit}'])
    } catch {continue}
    const existing=known.find(p=>p.repository===repository)
    const sources=[repository]
    const worktrees=join(repository,'.worktrees')
    if(directory(worktrees))for(const name of readdirSync(worktrees)){
      const path=join(worktrees,name)
      if(directory(path) && existsSync(join(path,'AGENTS.md')))sources.push(path)
    }
    result.push({repository,sources,existing})
  }
  return result
}

function sourceSummary(path) {
  const entry=join(path,'AGENTS.md')
  const skills=['.codex/skills','skills'].flatMap(folder=>{
    const dir=join(path,folder)
    return directory(dir)?readdirSync(dir).filter(name=>existsSync(join(dir,name,'SKILL.md'))):[]
  })
  const instructions=lstatSync(entry,{throwIfNoEntry:false})?.isFile()===true
  return {instructionsRoot:path,instructions,skills:[...new Set(skills)].sort(),
    missing:['repo-simplify','repo-delivery-understanding'].filter(skill=>!skills.includes(skill))}
}

export async function registerFolders(command,ui,grant) {
  const {tr,choose}=ui
  const known=await command('factory.projects')
  const rows=discoverProjects(ui.folder(),known)
  if(!rows.length)return ui.info(tr('Nenhuma pasta Git encontrada.','No Git folders found.'))
  const selected=ui.multi(tr('Selecione os projetos. Uma fonte externa pode ser escolhida na próxima tela.','Select projects. You can select external instructions next.'),
    rows.map(({repository,sources,existing},i)=>[String(i),basename(repository),existing?tr('Manter cadastro','Keep registration'):
      sources.length>1?tr('Escolher fonte','Choose source'):existsSync(join(repository,'AGENTS.md'))?'AGENTS.md':tr('Falta AGENTS.md','Missing AGENTS.md')]))
  const records=[]
  for(const index of new Set(selected)){
    const {repository,sources,existing}=rows[Number(index)]
    if(existing){records.push({repository,existing:existing.id});continue}
    records.push({repository,sources,...sourceSummary(repository)})
  }
  while(records.length){
    const value=choose(tr('Revise a fonte de cada projeto. Selecione uma linha para editar.','Review instruction sources. Select a row to edit.'),[
      ['preview',tr('Conferir seleção completa','Preview selection')],
      ...records.map((row,i)=>[String(i),basename(row.repository)+' · '+(row.existing?tr('Manter fonte atual','Keep existing source'):
        row.instructionsRoot+' · '+(row.instructions?row.skills.length+' skills':tr('Falta AGENTS.md','Missing AGENTS.md')))])])
    if(value==='preview')break
    const row=records[Number(value)]
    const action=choose(row.repository,[['skip',tr('Adiar','Skip')],...(row.existing?[]:[
      ...row.sources.map((path,i)=>[String(i),path]),['other',tr('Outra pasta','Another folder')]])])
    if(action==='skip') records.splice(Number(value),1)
    else Object.assign(row,sourceSummary(action==='other'?realpathSync(ui.folder()):row.sources[Number(action)]))
  }
  if(!records.length)return []
  const packet=records.map(({sources,...row})=>row)
  if(!await ui.confirm(grant?tr('Cadastrar e compartilhar projetos e históricos selecionados','Register and share the selected projects and histories'):
    tr('Cadastrar seleção local. Pastas sem AGENTS.md serão adiadas.','Register locally. Missing AGENTS.md entries will be skipped.'),packet))return []
  const saved=[], skipped=[]
  for(const row of packet){
    try {
      if(row.existing){
        const current=(await command('factory.projects',{projectId:row.existing}))[0]
        assert(current?.repository===row.repository && current.id===row.existing,'Changed project.')
        grant?.(current.id)
        saved.push({projectId:current.id,name:current.name})
      }else{
        const {repository,...source}=row
        assert(row.instructions && realpathSync(repository)===repository && realpathSync(row.instructionsRoot)===row.instructionsRoot &&
          digest(source)===digest(sourceSummary(row.instructionsRoot)),'Review instructions.')
        const project=await command('project.prepare',{repository,instructionsRoot:row.instructionsRoot})
        grant?.(project.id)
        saved.push({projectId:project.id,name:project.name})
      }
    } catch {skipped.push(row.repository)}
  }
  ui.show({saved,skipped})
  return saved
}

export async function setup(command,ui,actions,grant,projectId) {
  const {choose,tr}=ui
  for(;;){
    const status=await command('factory.setup-status',{projectId})
    const action=choose(tr('Configuração opcional · permite ajustar preferências. Nenhuma atividade será iniciada.','Optional setup · change preferences. No activity will start.'),[
      ['done',tr('Fechar sem outras alterações','Close without further changes')],
      ['language',tr('Idioma','Language')+' · '+status.locale],
      ['provider',tr('Assinaturas','Subscriptions')+' · Codex '+status.codex],
      ['github','GitHub · '+status.github],['jira','Jira · '+status.jira],
      ['notifications',tr('Avisos do desktop','Desktop alerts')+' · '+(status.notifications?'ON':'OFF')],
      ['conduct',tr('Autonomia após aprovação do plano','After plan approval')+' · '+status.conduct],
      ['activity-limits',tr('Orçamento de novas atividades','New activity budgets')],
      ...(!projectId?[['projects',tr('Selecionar projetos e fontes','Choose projects and instruction sources')]]:[])])
    if(action==='done')return status
    try {
      if(action==='language'){
        const locale=choose('Idioma / Language',[['pt-BR','Português'],['en','English']])
        await command('factory.locale',{locale})
        ui.language?.(locale)
      }else if(action==='projects')await registerFolders(command,ui,grant)
      else if(action==='provider')await actions.connect()
      else if(action==='notifications')await command('settings.notifications',{enabled:!status.notifications})
      else if(action==='activity-limits')await actions.settings(projectId,'activity-limits')
      else if(action==='conduct'){
        const mode=choose(tr('Padrão para novas implementações','New implementation default'),[
          ['manual',tr('Decisões manuais','Manual decisions')],['assisted',tr('Assistida · delegar propostas e lint','Assisted · delegate proposals and lint')],
          ['automatic',tr('Conduzir até revisão humana após aprovação do plano','Continue to human review after plan approval')]])
        if(await ui.confirm(tr('Salvar preferência','Save preference'),{projectId,mode}))await command('settings.conduct',{projectId,mode})
      }else await actions.connections(action)
    } catch(error) {
      if(!(error instanceof Closed))ui.info(tr('Etapa incompleta. Confira o acesso e o estado no painel.','Step incomplete. Check access and panel status.'))
    }
  }
}
