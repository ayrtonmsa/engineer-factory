// Run from Windows with Node 24. Keep Windows paths out of shell command strings.
import {execFileSync} from 'node:child_process'
import {win32} from 'node:path'

export function installWsl(args,{platform=process.platform,systemRoot=process.env.SystemRoot,run=execFileSync}={}){
  if(platform!=='win32')throw Error('Run this installer on Windows.')
  const [distribution,file,sha,mode]=args
  if(args.length<3 || args.length>4 || (args.length===4 && mode!=='--install') ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(distribution) ||
    !/^[a-z]:\\[^\r\n\0]+\.deb$/i.test(file) || !/^[a-f0-9]{64}$/i.test(sha))
    throw Error('Expected a distribution, absolute Windows .deb path, trusted SHA-256 and optional --install.')
  const exe=win32.join(systemRoot,'System32','wsl.exe')
  const guest=(argv,stdio='pipe')=>run(exe,['--distribution',distribution,'--cd','~','--exec',...argv],
    {encoding:'utf8',stdio,shell:false})
  if(!/microsoft.*WSL2/i.test(guest(['/usr/bin/uname','-r'])))throw Error('Expected a WSL 2 kernel.')
  const linuxPath=path=>{
    const result=guest(['/usr/bin/wslpath','-a','-u',path]).trimEnd()
    if(!/^\/[^\r\n\0]+$/.test(result))throw Error('Check Windows drive sharing.')
    return result
  }
  guest(['/bin/bash',linuxPath(win32.join(import.meta.dirname,'install-guest.sh')),linuxPath(file),sha,
    mode ?? '--preview','wsl'],'inherit')
}

if(import.meta.main){
  try{installWsl(process.argv.slice(2))}
  catch(error){console.error(error.message);process.exitCode=1}
}
