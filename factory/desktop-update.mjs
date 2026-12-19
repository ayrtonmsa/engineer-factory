// Independent desktop action. Never start or stop the engine to check an upgrade.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {constants,createReadStream} from 'node:fs'
import {chmod,copyFile,lstat,mkdtemp,unlink,rmdir} from 'node:fs/promises'
import {dirname,isAbsolute,join} from 'node:path'
import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import manifest from '../package.json' with {type:'json'}
import {readJson,writeJson} from '../src/files.mjs'
import {architecture,due,latest,downloadRelease} from './release-updates.mjs'
import {backupState,restoreState,rotateBackups,storageSummary} from './state-backup.mjs'
import {Closed,command,dialog,ui} from './local-dialog.mjs'

const read=(bin,args)=>execFileSync(bin,args,{stdio:'pipe',encoding:'utf8',timeout:120000}).trim()
const installed=()=>read('/usr/bin/dpkg-query',['-W','-f=${db:Status-Status} ${Version}','engineer-factory'])
const preview=(file,sha)=>read('/bin/bash',[join(import.meta.dirname,'../scripts/install-guest.sh'),file,sha,'--preview'])
  .replaceAll(/\/tmp\/engineer-factory\.[a-zA-Z0-9]{8}\/engineer-factory\.deb/g,'engineer-factory.deb')

async function checksum(file){
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(file,{flags:constants.O_RDONLY|constants.O_NOFOLLOW}))hash.update(chunk)
  return hash.digest('hex')
}

export async function prepareUpgrade({source,sha,confirm,open,current=installed,simulate=preview,expectedVersion}){
  if(!isAbsolute(source) || !source.endsWith('.deb') || /[\r\n]/.test(source) ||
    !/^[a-f0-9]{64}$/.test(sha) || !(await lstat(source)).isFile())return 'invalid'
  const before=current()
  if(!before.startsWith('installed '))return 'missing'
  const dir=await mkdtemp(join(dirname(source),'Factory-Update-'))
  const file=join(dir,'engineer-factory.deb')
  let handedOff=false
  try{
    await copyFile(source,file,constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE)
    await chmod(file,0o400)
    if(await checksum(file)!==sha)return 'invalid'
    const plan=simulate(file,sha)
    const [,version,arch]=/^Verified Engineer Factory (\S+) \((amd64|arm64)\)$/m.exec(plan) ?? []
    if(arch!==architecture() || (expectedVersion && version!==expectedVersion))return 'invalid'
    if(!version || !/^\d+\.\d+\.\d+(?:~(?:alpha|beta|rc)\.\d+)?$/.test(version))return 'invalid'
    if(await confirm({from:before.slice(10),to:version,preview:version.includes('~'),file,sha256:sha,plan})!==true)
      return 'cancelled'
    if(simulate(file,sha)!==plan || current()!==before || await checksum(file)!==sha)return 'changed'
    // The OS installer owns authorization and installation. It may read the file asynchronously.
    handedOff=true
    await open(file)
    return 'opened'
  }finally{
    if(!handedOff){
      await unlink(file).catch(error=>{if(error.code!=='ENOENT')throw error})
      await rmdir(dir)
    }
  }
}

const home=homedir()
const root=join(home,'.local/share/engineer-factory/desktop')
const settings=join(home,'.config/engineer-factory/release-check.json')
const retention=join(home,'.config/engineer-factory/backup-retention.json')
const {tr,info}=ui

export function configureRetention(keep,confirm,file=retention){
  if(!Number.isInteger(keep) || (keep!==0 && (keep<2 || keep>100)))throw Error('Invalid retention count.')
  if(confirm({keep,enabled:keep!==0})!==true)return false
  writeJson(file,{keep})
  return readJson(file).keep===keep
}

async function backup(){
  const storage=await storageSummary(root)
  if(storage.lowSpace && !ui.confirm(tr('Pouco espaço disponível. Continuar o backup?','Low disk space. Continue backup?'),storage))return null
  const copy=await backupState(root,packet=>ui.confirm(packet.reused?tr('Reutilizar backup idêntico verificado','Reuse identical verified backup'):tr(
    'Criar cópia privada do estado local, incluindo dados sensíveis. Manter fora do Git.',
    'Make a private copy of local state including sensitive data. Keep it outside Git.'),packet),{reuse:true})
  if(copy)info(tr('Backup verificado','Verified backup')+'\n'+copy.directory+'\nSHA-256 '+copy.digest)
  return copy
}

async function github(automatic){
  const config=existsSync(settings)?readJson(settings):{enabled:false}
  if(automatic){
    if(!due(config))return
    writeJson(settings,{enabled:true,lastCheck:Date.now()})
  }
  const release=await latest(manifest.version)
  if(!release){
    if(!automatic)info(tr('Sem versão estável mais nova.','No newer stable version.'))
    return
  }
  if(automatic){
    info(tr('Atualização disponível. Use Atualizações e backup no atalho.','Update available. Use Updates and backup on the shortcut.')+' '+release.version)
    return
  }
  ui.confirm(tr('Baixar do GitHub e verificar SHA-256. As notas são informativas.',
    'Download from GitHub and verify SHA-256. Release notes are informational.'),release)
  const parent=dialog(['--file-selection','--directory'])
  const source=await downloadRelease(release,parent)
  info(tr('Download verificado','Verified download')+'\n'+source+'\nSHA-256 '+release.sha)
  return install(source,release.sha,release.version)
}

export async function stopIdle({status,confirm,stop}){
  if((await status()).idle!==true)return 'busy'
  if(await confirm()!==true)return 'cancelled'
  if((await status()).idle!==true)return 'busy'
  await stop()
  return 'stopped'
}

async function main(){
  if(process.argv[2]==='--automatic')return github(true)
  const enabled=existsSync(settings) && readJson(settings).enabled===true
  const choice=ui.choose('Engineer Factory '+manifest.version,[
    ['local',tr('Verificar pacote local','Check local package')],
    ['github',tr('Consultar versão estável no GitHub','Check stable release on GitHub')],
    ['auto',enabled?tr('Desativar consulta diária','Disable daily check'):tr('Ativar consulta diária no GitHub ao abrir','Enable daily GitHub check at launch')],
    ['stop',tr('Parar serviço ocioso para manutenção','Stop idle service for maintenance')],
    ['retention',tr('Configurar retenção automática','Set automatic backup retention')],
    ['storage',tr('Espaço e retenção de backups','Storage and backup retention')],
    ['backup',tr('Criar backup local','Create local backup')],
    ['restore',tr('Restaurar backup local','Restore local backup')],
  ])
  if(choice==='auto'){
    if(!enabled)ui.confirm(tr('Permitir consulta pública ao GitHub uma vez ao dia ao abrir, sem download automático.',
      'Allow a public GitHub check once daily at launch, with no automatic download.'),{repository:'ayrtonmsa/engineer-factory'})
    return writeJson(settings,{enabled:!enabled,lastCheck:0})
  }
  if(choice==='github')return github(false)
  if(choice==='stop'){
    const service='engineer-factory-desktop.service'
    const result=await stopIdle({
      status:()=>command('factory.upgrade-status'),
      confirm:()=>ui.confirm(tr('Fechei os clientes. Parar este serviço ocioso.','I closed my clients. Stop this idle service.'),{service}),
      stop:()=>read('/usr/bin/systemctl',['--user','stop',service]),
    })
    if(result==='cancelled')return
    return info(result==='stopped'?tr('Serviço parado. Reabra Atualizações e backup.','Service stopped. Reopen Updates and backup.'):
      tr('Conclua as atividades e desative as políticas primeiro.','Finish work and disable policies first.'))
  }
  if(choice==='retention'){
    const keep=Number(ui.entry(tr('Backups verificados a manter após um novo backup local (2 a 100, 0 desativa)',
      'Verified copies to keep after a new desktop backup (2 to 100, 0 disables)'), '2'))
    configureRetention(keep,packet=>ui.confirm(tr('Salvar política local de exclusão automática de backups antigos verificados',
      'Save local policy for automatically removing old verified backups'),packet))
    return
  }
  if(choice==='storage'){
    ui.show(await storageSummary(root))
    const keep=Number(ui.entry(tr('Quantos backups verificados manter? Mínimo 2.','How many verified backups to keep? Minimum 2.')))
    const result=await rotateBackups(root,keep,packet=>ui.confirm(tr('Excluir permanentemente as cópias listadas','Permanently remove listed copies'),packet))
    return ui.show(result)
  }
  if(choice==='backup')return backup()
  if(choice==='restore'){
    const directory=dialog(['--file-selection','--directory','--filename='+dirname(root)+'/'])
    const result=await restoreState(root,directory,packet=>ui.confirm(tr(
      'Restaurar este estado e preservar o atual. O pacote e ações externas não serão revertidos.',
      'Restore this state and preserve the current one. Package and external actions will remain unchanged.'),packet))
    if(result)info(tr('Restaurado. Estado anterior em','Restored. Previous state in')+'\n'+result.previous)
    return
  }
  if(choice!=='local')return
  const source=dialog(['--file-selection','--file-filter=*.deb'])
  const sha=ui.entry(tr('SHA-256 obtido de uma fonte confiável','SHA-256 from a trusted source')).trim().toLowerCase()
  return install(source,sha)
}

async function install(source,sha,expectedVersion){
  let staged
  const result=await prepareUpgrade({source,sha,expectedVersion,open:file=>{staged=file;ui.open(file)},
    confirm:async packet=>{
      ui.confirm((packet.preview?tr('Versão experimental. ','Experimental build. '):'')+
        tr('Fechei os clientes. Preparar backup e abrir o instalador do sistema.',
          'I closed clients. Prepare a backup and open the system installer.'),packet)
      return !existsSync(root) || Boolean(await backup())
    }})
  if(result==='cancelled')return
  if(result==='opened')return info(tr('Confirme a versão no instalador. Após concluir ou cancelar, remova a cópia se não precisar dela.',
    'Check the version in the installer. After finishing or cancelling, remove this copy if no longer needed.')+'\n'+staged)
  info(tr('Atualização bloqueada. Confira o SHA-256, a instalação existente e se a prévia mudou.',
    'Update blocked. Check the SHA-256, current installation and whether the preview changed.'))
}
if(import.meta.main)main().catch(error=>{
  if(error instanceof Closed || process.argv[2]==='--automatic')return
  process.exitCode=1
  ui.info(ui.tr('Confira a origem, a integridade do pacote ou backup, o espaço e o acesso à pasta. Conclua as atividades, desative políticas e pare o serviço antes de tentar novamente.',
    'Check the source, package or backup integrity, space and folder access. Finish work, disable policies and stop the service before retrying.'))
})
