import {desktopLogin} from './pilot.mjs'
import {execFileSync,spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'

export class Closed extends Error {}
const data = process.env.ENGINEER_FACTORY_DATA || process.env.ENGINEER_LOOP_DATA || resolve(import.meta.dirname,'../.data')
let en = false
const tr = (pt, english) => en ? english : pt
function dialog(args, input) {
  try {
    const dialogArgs=['/usr/bin/zenity','--title=Engineer Factory',...args]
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
async function command(command,input={}) {
  if(command.startsWith('factory.archive-')){
    const {archiveCommand}=await import('./recovery-archive.mjs')
    return archiveCommand(data,command,input)
  }
  const {origin,token} = JSON.parse(readFileSync(join(data,'session.json')))
  if(!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)) throw Error()
  const response = await fetch(origin+'/api/command',{method:'POST',redirect:'error',signal:AbortSignal.timeout(command==='verification.run'?1950000:command==='task.install-approve'?350000:['source.import','git.prepare-imported-pr','task.create'].includes(command)?150000:30000),
    headers:{'Content-Type':'application/json','X-Engineer-Token':token},body:JSON.stringify({command,input})})
  if (!response.ok) throw Error()
  return response.json()
}
export function confirmDialog(label,packet,signal,launch=spawn){
  signal.throwIfAborted()
  const args=['/usr/bin/zenity','--title=Engineer Factory','--text-info','--width=900','--height=680','--checkbox='+label]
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
