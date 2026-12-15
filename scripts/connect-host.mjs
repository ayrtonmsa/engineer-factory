// Host-only utility. Never execute the command supplied in an imported JSON file.
import {execFileSync} from 'node:child_process'
import {accessSync,constants,readFileSync,realpathSync,statSync} from 'node:fs'
import {homedir} from 'node:os'
import {delimiter,isAbsolute,join,win32} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {hostConnection} from '../factory/host-bridge.mjs'

function check(condition,message){
  if(!condition)throw Error(message)
}

export function parseConnection(input,platform=process.platform,systemRoot=process.env.SystemRoot){
  check(['win32','darwin'].includes(platform),'Unsupported host.')
  const names=Object.keys(input?.mcpServers ?? {})
  check(names.length===1,'Select one server.')
  const [name]=names
  const {args}=input.mcpServers[name] ?? {}
  check(Array.isArray(args),'Missing arguments.')
  const windows=platform==='win32'
  const target=windows ? {distribution:args[1],user:args[3]} : {port:args.at(-3),user:String(args.at(-2)).split('@')[0]}
  const launcher='/home/'+target.user+'/.local/share/engineer-factory/desktop/clients/'+name+'/mcp'
  const expected=hostConnection(windows?'wsl':'mac',target,name,launcher)
  check(isDeepStrictEqual(expected,input),'Only an unmodified packaged guest entry is accepted.')
  const connection=expected.mcpServers[name]
  if(windows){
    check(/^[a-z]:\\Windows$/i.test(systemRoot),'Check the Windows system directory.')
    connection.command=win32.join(systemRoot,'System32','wsl.exe')
  }
  return {name,...connection}
}

export function findClient(kind,path=process.env.PATH,platform=process.platform){
  check(['codex','claude'].includes(kind),'Unsupported client.')
  for(const dir of path.split(delimiter).filter(isAbsolute)){
    const file=join(dir,platform==='win32'?kind+'.exe':kind)
    try{
      accessSync(file,constants.X_OK)
      if(statSync(file).isFile())return realpathSync(file)
    }catch{}
  }
  throw Error('Client CLI not found.')
}

function invoke(bin,args){
  return execFileSync(bin,['mcp',...args],{cwd:homedir(),stdio:'pipe',encoding:'utf8',timeout:20000,shell:false})
}

export function registerCodex(bin,{name,command,args},confirm,run=invoke){
  const inspect=()=>{
    const entries=JSON.parse(run(bin,['list','--json']))
    check(Array.isArray(entries),'Invalid client response.')
    const matches=entries.filter(item=>item.name===name)
    if(!matches.length)return false
    const [{transport:t,enabled}]=matches
    check(matches.length===1 && enabled===true && t?.type==='stdio' && t.command===command &&
      isDeepStrictEqual(t.args,args) && t.cwd==null && t.env==null && !t.env_vars?.length,
      'Conflicting or disabled entry. No automatic replacement.')
    return true
  }
  if(confirm({bin,name,command,args:[...args]})!==true)return 'cancelled'
  if(inspect())return 'present'
  run(bin,['add',name,'--',command,...args])
  check(inspect(),'Registration not confirmed.')
  return 'added'
}

// The user-scoped add operation refuses duplicates. A Claude get/list would
// health-check servers and could start an existing entry before it was reviewed.
export function registerClaude(bin,{name,command,args},confirm,run=invoke){
  if(confirm({bin,name,command,args:[...args]})!==true)return 'cancelled'
  run(bin,['add-json','--scope','user',name,JSON.stringify({type:'stdio',command,args})])
  return 'added'
}

export function manualFields({name,command,args}){
  return [name,command,...args].join('\n')
}

function dialog({bin,name,command,args},client){
  const pt=/^pt/i.test(Intl.DateTimeFormat().resolvedOptions().locale)
  const question=pt?'Adicionar esta conexão ao perfil global do '+client+'? Confira o destino e o executável.':
    'Add this connection to the global '+client+' profile? Check the destination and executable.'
  const text=[question,bin,name,command,...args].join('\n')
  const options={encoding:'utf8',stdio:'pipe',env:{...process.env,EF_CONFIRM:text}}
  if(process.platform==='darwin'){
    const script='button returned of (display dialog (system attribute "EF_CONFIRM") buttons {"Cancel", "OK"} default button 1 with title "Engineer Factory")'
    return execFileSync('/usr/bin/osascript',['-e',script],options).trim()==='OK'
  }
  const shell=win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const script="Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show($env:EF_CONFIRM,'Engineer Factory','YesNo','Question','Button2')"
  return execFileSync(shell,['-NoProfile','-NonInteractive','-Command',script],options).trim()==='Yes'
}

if(import.meta.main===undefined)throw Error('Use Node 24.12 or later.')
if(import.meta.main){
  try{
    const [file,kind='codex',...extra]=process.argv.slice(2)
    check(file && !extra.length && statSync(file).isFile() && statSync(file).size<=16384,'Select the guest JSON.')
    const entry=parseConnection(JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,'')))
    if(kind==='openbot'){
      console.log(manualFields(entry))
      process.exit(0)
    }
    const bin=findClient(kind)
    const register=kind==='claude'?registerClaude:registerCodex
    const status=register(bin,entry,request=>dialog(request,kind==='claude'?'Claude Code':'Codex'))
    console.log(status)
    if(status==='cancelled')process.exitCode=2
  }catch{
    console.error('Check the packaged guest entry, client CLI and existing configuration. Registration not confirmed.')
    process.exitCode=1
  }
}
